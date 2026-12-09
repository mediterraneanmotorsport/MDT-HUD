// Native DirectX 12 Interop Bridge for AMD FidelityFX FSR 4.0 ML / FSR 3.1 (FG + SR)
// Zero-copy VRAM sharing with MDT-FG's DX11 worker via NT shared handles (`OpenSharedHandle`).
// Own implementation; Veyra-NRVideo (GPL-3.0) was only a design reference, no code copied.

#include <windows.h>
#include <d3d12.h>
#include <dxgi1_6.h>
#include <wrl/client.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <intrin.h>
#include <mutex>
#include <string>
#include <vector>

#include "ffx_api.h"
#include "ffx_api_loader.h"
#include "ffx_framegeneration.h"
#include "dx12/ffx_api_dx12.h"
#include "dx12/ffx_api_framegeneration_dx12.h"
#include "ffx_upscale.h"

#include "xess_fg/xefg_swapchain.h"
#include "xess_fg/xefg_swapchain_d3d12.h"
#include "xell/xell.h"
#include "xell/xell_d3d12.h"

using Microsoft::WRL::ComPtr;

namespace {

void set_err(char* buf, uint32_t cap, const char* msg) {
    if (!buf || cap == 0) return;
    std::snprintf(buf, cap, "%s", msg ? msg : "");
}

FfxApiResource make_ffx_res(ID3D12Resource* res, uint32_t state) {
    FfxApiResource api{};
    if (!res) return api;
    const D3D12_RESOURCE_DESC d = res->GetDesc();
    api.resource = res;
    api.description.type = FFX_API_RESOURCE_TYPE_TEXTURE2D;
    switch (d.Format) {
        case DXGI_FORMAT_R8G8B8A8_UNORM: api.description.format = FFX_API_SURFACE_FORMAT_R8G8B8A8_UNORM; break;
        case DXGI_FORMAT_R16G16_FLOAT:   api.description.format = FFX_API_SURFACE_FORMAT_R16G16_FLOAT; break;
        case DXGI_FORMAT_R32_FLOAT:      api.description.format = FFX_API_SURFACE_FORMAT_R32_FLOAT; break;
        default:                         api.description.format = FFX_API_SURFACE_FORMAT_UNKNOWN; break;
    }
    api.description.width = uint32_t(d.Width);
    api.description.height = d.Height;
    api.description.depth = d.DepthOrArraySize;
    api.description.mipCount = d.MipLevels;
    api.description.flags = 0;
    api.description.usage = FFX_API_RESOURCE_USAGE_READ_ONLY;
    if (d.Flags & D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS) {
        api.description.usage = FfxApiResourceUsage(api.description.usage | FFX_API_RESOURCE_USAGE_UAV);
    }
    api.state = state;
    return api;
}

void transition(ID3D12GraphicsCommandList* cmd, ID3D12Resource* res,
                D3D12_RESOURCE_STATES before, D3D12_RESOURCE_STATES after) {
    if (!res || before == after) return;
    D3D12_RESOURCE_BARRIER b{};
    b.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    b.Transition.pResource = res;
    b.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    b.Transition.StateBefore = before;
    b.Transition.StateAfter = after;
    cmd->ResourceBarrier(1, &b);
}

struct FfxRuntime {
    HMODULE loader = nullptr;
    HMODULE fg_provider = nullptr;
    HMODULE sr_provider = nullptr;
    ffxFunctions fns{};
    bool loaded = false;
};

FfxRuntime& get_ffx_runtime(const wchar_t* runtime_dir) {
    static FfxRuntime rt;
    if (rt.loaded || !runtime_dir || !*runtime_dir) return rt;
    std::filesystem::path root(runtime_dir);
    auto load_abs = [&](const wchar_t* name) -> HMODULE {
        auto p = std::filesystem::absolute(root / name);
        return LoadLibraryExW(p.c_str(), nullptr,
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    };
    rt.loader = load_abs(L"amd_fidelityfx_loader_dx12.dll");
    rt.fg_provider = load_abs(L"amd_fidelityfx_framegeneration_dx12.dll");
    rt.sr_provider = load_abs(L"amd_fidelityfx_upscaler_dx12.dll");
    if (rt.loader) {
        ffxLoadFunctions(&rt.fns, rt.loader);
        if (rt.fns.CreateContext && rt.fns.DestroyContext && rt.fns.Query &&
            rt.fns.Configure && rt.fns.Dispatch) {
            rt.loaded = true;
        }
    }
    return rt;
}

struct FsrDx12Handle {
    ComPtr<ID3D12Device> device;
    ComPtr<ID3D12CommandQueue> queue;
    ComPtr<ID3D12CommandAllocator> alloc;
    ComPtr<ID3D12GraphicsCommandList> cmd;
    ComPtr<ID3D12Fence> fence;
    HANDLE fence_evt = nullptr;
    uint64_t fence_val = 0;

    // Zero-copy shared textures opened from DX11 worker
    ComPtr<ID3D12Resource> shared_color_in;
    ComPtr<ID3D12Resource> shared_motion_in;
    ComPtr<ID3D12Resource> shared_color_out;

    // Internal DX12 textures (UAV-capable for FSR FG & FSR SR)
    ComPtr<ID3D12Resource> color_work;
    ComPtr<ID3D12Resource> depth_const;
    ComPtr<ID3D12Resource> motion_work;
    ComPtr<ID3D12Resource> fg_out;
    ComPtr<ID3D12Resource> sr_out;

    ffxContext fg_ctx = nullptr;
    ffxContext sr_ctx = nullptr;
    ffxFunctions fns{};
    std::string fg_version;
    std::string sr_version;

    uint32_t width = 0;
    uint32_t height = 0;
    uint64_t frame_id = 0;
    bool fg_ready = false;
    bool sr_ready = false;
    bool use_ml_fg = false;

    void wait_gpu() {
        if (!queue || !fence || !fence_evt) return;
        const uint64_t v = ++fence_val;
        if (SUCCEEDED(queue->Signal(fence.Get(), v))) {
            if (fence->GetCompletedValue() < v) {
                if (SUCCEEDED(fence->SetEventOnCompletion(v, fence_evt))) {
                    WaitForSingleObject(fence_evt, 2000);
                }
            }
        }
    }
};

} // namespace

extern "C" {

// Creates a DX12 FidelityFX context sharing DX11 NT handles zero-copy in VRAM.
// `want_ml_fg`: 1 = prefer FSR 4.0 ML (RX 9000) with auto-fallback to FSR 3.1; 0 = FSR 3.1.
void* mdt_fsr_dx12_create(
    const wchar_t* runtime_dir,
    void* shared_color_in_handle,
    void* shared_motion_in_handle,
    void* shared_color_out_handle,
    uint32_t width,
    uint32_t height,
    int32_t want_ml_fg,
    char* ver_buf,
    uint32_t ver_cap,
    char* err_buf,
    uint32_t err_cap
) {
    if (!runtime_dir || !shared_color_in_handle || !shared_motion_in_handle || !shared_color_out_handle ||
        width < 64 || height < 64) {
        set_err(err_buf, err_cap, "Parámetros inválidos para FSR DX12");
        return nullptr;
    }

    auto& rt = get_ffx_runtime(runtime_dir);
    if (!rt.loaded) {
        if (!rt.loader) {
            char m[160];
            std::snprintf(m, sizeof(m), "No se pudo cargar amd_fidelityfx_loader_dx12.dll (error de Windows %lu)", GetLastError());
            set_err(err_buf, err_cap, m);
        } else {
            set_err(err_buf, err_cap, "amd_fidelityfx_loader_dx12.dll cargada pero sin funciones ffx* (¿compilado sin _WINDOWS?)");
        }
        return nullptr;
    }

    auto* h = new FsrDx12Handle();
    h->width = width;
    h->height = height;
    h->fns = rt.fns;

    if (FAILED(D3D12CreateDevice(nullptr, D3D_FEATURE_LEVEL_12_0, IID_PPV_ARGS(&h->device)))) {
        set_err(err_buf, err_cap, "D3D12CreateDevice falló");
        delete h;
        return nullptr;
    }

    D3D12_COMMAND_QUEUE_DESC qd{};
    qd.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    qd.Priority = D3D12_COMMAND_QUEUE_PRIORITY_HIGH;
    if (FAILED(h->device->CreateCommandQueue(&qd, IID_PPV_ARGS(&h->queue))) ||
        FAILED(h->device->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, IID_PPV_ARGS(&h->alloc))) ||
        FAILED(h->device->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, h->alloc.Get(), nullptr, IID_PPV_ARGS(&h->cmd))) ||
        FAILED(h->device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&h->fence)))) {
        set_err(err_buf, err_cap, "No se pudo crear cola/command list DX12");
        delete h;
        return nullptr;
    }
    h->cmd->Close();
    h->fence_evt = CreateEventW(nullptr, FALSE, FALSE, nullptr);

    // Open zero-copy DX11 NT shared handles in DX12
    if (FAILED(h->device->OpenSharedHandle(static_cast<HANDLE>(shared_color_in_handle), IID_PPV_ARGS(&h->shared_color_in))) ||
        FAILED(h->device->OpenSharedHandle(static_cast<HANDLE>(shared_motion_in_handle), IID_PPV_ARGS(&h->shared_motion_in))) ||
        FAILED(h->device->OpenSharedHandle(static_cast<HANDLE>(shared_color_out_handle), IID_PPV_ARGS(&h->shared_color_out)))) {
        set_err(err_buf, err_cap, "OpenSharedHandle DX11->DX12 falló");
        if (h->fence_evt) CloseHandle(h->fence_evt);
        delete h;
        return nullptr;
    }

    // Create internal DX12 UAV textures for FSR FG & FSR SR
    D3D12_HEAP_PROPERTIES hp{};
    hp.Type = D3D12_HEAP_TYPE_DEFAULT;
    auto make_tex = [&](DXGI_FORMAT fmt, D3D12_RESOURCE_FLAGS flags, ComPtr<ID3D12Resource>& out) -> bool {
        D3D12_RESOURCE_DESC d{};
        d.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
        d.Width = width;
        d.Height = height;
        d.DepthOrArraySize = 1;
        d.MipLevels = 1;
        d.Format = fmt;
        d.SampleDesc.Count = 1;
        d.Flags = flags;
        return SUCCEEDED(h->device->CreateCommittedResource(
            &hp, D3D12_HEAP_FLAG_NONE, &d, D3D12_RESOURCE_STATE_COMMON, nullptr, IID_PPV_ARGS(&out)));
    };

    if (!make_tex(DXGI_FORMAT_R8G8B8A8_UNORM, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS, h->color_work) ||
        !make_tex(DXGI_FORMAT_R32_FLOAT, D3D12_RESOURCE_FLAG_NONE, h->depth_const) ||
        !make_tex(DXGI_FORMAT_R16G16_FLOAT, D3D12_RESOURCE_FLAG_NONE, h->motion_work) ||
        !make_tex(DXGI_FORMAT_R8G8B8A8_UNORM, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS, h->fg_out) ||
        !make_tex(DXGI_FORMAT_R8G8B8A8_UNORM, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS, h->sr_out)) {
        set_err(err_buf, err_cap, "No se pudieron crear texturas internas DX12 para FSR");
        if (h->fence_evt) CloseHandle(h->fence_evt);
        delete h;
        return nullptr;
    }

    // 1. Initialize FSR Frame Generation (prefer 4.0 ML on RX 9000, fallback cleanly to 3.1.x)
    if (rt.fg_provider) {
        uint64_t count = 0;
        ffxQueryDescGetVersions qv{};
        qv.header.type = FFX_API_QUERY_DESC_TYPE_GET_VERSIONS;
        qv.createDescType = FFX_API_CREATE_CONTEXT_DESC_TYPE_FRAMEGENERATION;
        qv.device = h->device.Get();
        qv.outputCount = &count;
        if (h->fns.Query(nullptr, &qv.header) == FFX_API_RETURN_OK && count > 0 && count <= 64) {
            std::vector<uint64_t> ids(size_t(count), 0);
            std::vector<const char*> names(size_t(count), nullptr);
            qv.versionIds = ids.data();
            qv.versionNames = names.data();
            if (h->fns.Query(nullptr, &qv.header) == FFX_API_RETURN_OK) {
                uint64_t id_ml = 0, id_31 = 0;
                for (size_t i = 0; i < size_t(count); ++i) {
                    const std::string_view nm = names[i] ? names[i] : "";
                    if (!id_ml && nm.find("4.0.") != std::string_view::npos) id_ml = ids[i];
                    if (!id_31 && nm.find("3.1.") != std::string_view::npos) id_31 = ids[i];
                }
                const uint64_t chosen = (want_ml_fg && id_ml) ? id_ml : (id_31 ? id_31 : ids[0]);
                ffxOverrideVersion ov{};
                ov.header.type = FFX_API_DESC_TYPE_OVERRIDE_VERSION;
                ov.versionId = chosen;
                ffxCreateContextDescFrameGenerationVersion fv{};
                fv.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_FRAMEGENERATION_VERSION;
                fv.version = FFX_FRAMEGENERATION_VERSION;
                fv.header.pNext = &ov.header;
                ffxCreateBackendDX12Desc bk{};
                bk.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_BACKEND_DX12;
                bk.device = h->device.Get();
                bk.header.pNext = &fv.header;
                ffxCreateContextDescFrameGeneration fg_desc{};
                fg_desc.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_FRAMEGENERATION;
                fg_desc.header.pNext = &bk.header;
                fg_desc.flags = FFX_FRAMEGENERATION_ENABLE_DISPLAY_RESOLUTION_MOTION_VECTORS;
                fg_desc.displaySize = {width, height};
                fg_desc.maxRenderSize = {width, height};
                fg_desc.backBufferFormat = FFX_API_SURFACE_FORMAT_R8G8B8A8_UNORM;
                if (h->fns.CreateContext(&h->fg_ctx, &fg_desc.header, nullptr) == FFX_API_RETURN_OK && h->fg_ctx) {
                    ffxQueryGetProviderVersion pv{};
                    pv.header.type = FFX_API_QUERY_DESC_TYPE_GET_PROVIDER_VERSION;
                    if (h->fns.Query(&h->fg_ctx, &pv.header) == FFX_API_RETURN_OK && pv.versionName) {
                        h->fg_version = pv.versionName;
                    }
                    h->fg_ready = true;
                    h->use_ml_fg = (h->fg_version.find("4.0.") != std::string::npos);
                }
            }
        }
    }

    // 2. Initialize FSR 3.1 / 4.0 Upscaler (Super Resolution 1:1 / Native AA + Sharpness)
    if (rt.sr_provider) {
        ffxCreateBackendDX12Desc bk{};
        bk.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_BACKEND_DX12;
        bk.device = h->device.Get();
        ffxCreateContextDescUpscale up{};
        up.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_UPSCALE;
        up.header.pNext = &bk.header;
        up.flags = FFX_UPSCALE_ENABLE_DISPLAY_RESOLUTION_MOTION_VECTORS;
        up.maxRenderSize = {width, height};
        up.maxUpscaleSize = {width, height};
        if (h->fns.CreateContext(&h->sr_ctx, &up.header, nullptr) == FFX_API_RETURN_OK && h->sr_ctx) {
            ffxQueryGetProviderVersion pv{};
            pv.header.type = FFX_API_QUERY_DESC_TYPE_GET_PROVIDER_VERSION;
            if (h->fns.Query(&h->sr_ctx, &pv.header) == FFX_API_RETURN_OK && pv.versionName) {
                h->sr_version = pv.versionName;
            }
            h->sr_ready = true;
        }
    }

    if (!h->fg_ready && !h->sr_ready) {
        set_err(err_buf, err_cap, "No se pudo inicializar ni FSR FG ni FSR SR en DX12");
        if (h->fence_evt) CloseHandle(h->fence_evt);
        delete h;
        return nullptr;
    }

    if (ver_buf && ver_cap > 0) {
        std::snprintf(ver_buf, ver_cap, "FG:%s SR:%s",
            h->fg_ready ? h->fg_version.c_str() : "off",
            h->sr_ready ? h->sr_version.c_str() : "off");
    }
    return static_cast<void*>(h);
}

// Dispatches FSR 3.1 / 4.0 ML Frame Generation (and/or FSR 3.1 / 4.0 SR) on DX12 GPU.
// `run_sr`: 1 = apply FSR 3.1/4.0 Upscaler to input color first.
// `run_fg`: 1 = generate FSR 3.1/4.0 ML midpoint frame into shared_color_out.
// Returns 1 on success, 0 on failure.
int32_t mdt_fsr_dx12_dispatch(
    void* handle_ptr,
    int32_t run_sr,
    int32_t run_fg,
    float elapsed_ms,
    float sr_sharpness
) {
    if (!handle_ptr) return 0;
    auto* h = static_cast<FsrDx12Handle*>(handle_ptr);
    if ((run_fg && !h->fg_ready) && (run_sr && !h->sr_ready)) return 0;

    if (FAILED(h->alloc->Reset()) || FAILED(h->cmd->Reset(h->alloc.Get(), nullptr))) return 0;
    auto* cmd = h->cmd.Get();

    // Copy shared DX11 color & motion into DX12 working textures
    transition(cmd, h->shared_color_in.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_SOURCE);
    transition(cmd, h->color_work.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_DEST);
    cmd->CopyResource(h->color_work.Get(), h->shared_color_in.Get());
    transition(cmd, h->shared_color_in.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE, D3D12_RESOURCE_STATE_COMMON);
    transition(cmd, h->color_work.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_COMMON);

    transition(cmd, h->shared_motion_in.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_SOURCE);
    transition(cmd, h->motion_work.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_DEST);
    cmd->CopyResource(h->motion_work.Get(), h->shared_motion_in.Get());
    transition(cmd, h->shared_motion_in.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE, D3D12_RESOURCE_STATE_COMMON);
    transition(cmd, h->motion_work.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_COMMON);

    ID3D12Resource* active_color = h->color_work.Get();
    const float dt = (std::isfinite(elapsed_ms) && elapsed_ms > 0.5f) ? elapsed_ms : 16.6667f;
    const bool reset = (h->frame_id == 0);

    // Optional FSR 3.1 / 4.0 Super Resolution (Native AA + RCAS sharpness)
    if (run_sr && h->sr_ready) {
        ffxDispatchDescUpscale u{};
        u.header.type = FFX_API_DISPATCH_DESC_TYPE_UPSCALE;
        u.commandList = cmd;
        u.color = make_ffx_res(h->color_work.Get(), FFX_API_RESOURCE_STATE_COMMON);
        u.depth = make_ffx_res(h->depth_const.Get(), FFX_API_RESOURCE_STATE_COMMON);
        u.motionVectors = make_ffx_res(h->motion_work.Get(), FFX_API_RESOURCE_STATE_COMMON);
        u.output = make_ffx_res(h->sr_out.Get(), FFX_API_RESOURCE_STATE_COMMON);
        u.jitterOffset = {0.0f, 0.0f};
        u.motionVectorScale = {1.0f, 1.0f};
        u.renderSize = {h->width, h->height};
        u.upscaleSize = {h->width, h->height};
        u.enableSharpening = sr_sharpness > 0.01f;
        u.sharpness = sr_sharpness;
        u.frameTimeDelta = dt;
        u.preExposure = 1.0f;
        u.reset = reset;
        u.cameraNear = 0.1f;
        u.cameraFar = 1000.0f;
        u.cameraFovAngleVertical = 1.0f;
        u.viewSpaceToMetersFactor = 1.0f;
        if (h->fns.Dispatch(&h->sr_ctx, &u.header) == FFX_API_RETURN_OK) {
            active_color = h->sr_out.Get();
        }
    }

    ID3D12Resource* final_out = active_color;

    // Optional FSR 3.1 / 4.0 ML Frame Generation
    if (run_fg && h->fg_ready) {
        ffxConfigureDescFrameGeneration cfg{};
        cfg.header.type = FFX_API_CONFIGURE_DESC_TYPE_FRAMEGENERATION;
        cfg.flags = FFX_FRAMEGENERATION_FLAG_NO_SWAPCHAIN_CONTEXT_NOTIFY;
        cfg.frameGenerationEnabled = true;
        cfg.frameID = h->frame_id;
        cfg.generationRect = {0, 0, int32_t(h->width), int32_t(h->height)};
        h->fns.Configure(&h->fg_ctx, &cfg.header);

        ffxDispatchDescFrameGenerationPrepareV2 prep{};
        prep.header.type = FFX_API_DISPATCH_DESC_TYPE_FRAMEGENERATION_PREPARE_V2;
        prep.commandList = cmd;
        prep.frameID = h->frame_id;
        prep.renderSize = {h->width, h->height};
        prep.motionVectorScale = {1.0f, 1.0f};
        prep.frameTimeDelta = dt;
        prep.reset = reset;
        prep.cameraNear = 0.1f;
        prep.cameraFar = 1000.0f;
        prep.cameraFovAngleVertical = 1.0f;
        prep.viewSpaceToMetersFactor = 1.0f;
        prep.cameraRight[0] = 1.0f;
        prep.cameraUp[1] = 1.0f;
        prep.cameraForward[2] = 1.0f;
        prep.depth = make_ffx_res(h->depth_const.Get(), FFX_API_RESOURCE_STATE_COMMON);
        prep.motionVectors = make_ffx_res(h->motion_work.Get(), FFX_API_RESOURCE_STATE_COMMON);
        h->fns.Dispatch(&h->fg_ctx, &prep.header);

        ffxDispatchDescFrameGeneration gen{};
        gen.header.type = FFX_API_DISPATCH_DESC_TYPE_FRAMEGENERATION;
        gen.commandList = cmd;
        gen.frameID = h->frame_id;
        gen.reset = reset;
        gen.presentColor = make_ffx_res(active_color, FFX_API_RESOURCE_STATE_COMMON);
        gen.outputs[0] = make_ffx_res(h->fg_out.Get(), FFX_API_RESOURCE_STATE_COMMON);
        gen.numGeneratedFrames = 1;
        gen.generationRect = cfg.generationRect;
        gen.backbufferTransferFunction = FFX_API_BACKBUFFER_TRANSFER_FUNCTION_SRGB;
        gen.minMaxLuminance[0] = 0.0f;
        gen.minMaxLuminance[1] = 1000.0f;
        if (h->fns.Dispatch(&h->fg_ctx, &gen.header) == FFX_API_RETURN_OK) {
            final_out = h->fg_out.Get();
        }
    }

    // Copy result back into shared DX11 output texture
    transition(cmd, final_out, D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_SOURCE);
    transition(cmd, h->shared_color_out.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_DEST);
    cmd->CopyResource(h->shared_color_out.Get(), final_out);
    transition(cmd, final_out, D3D12_RESOURCE_STATE_COPY_SOURCE, D3D12_RESOURCE_STATE_COMMON);
    transition(cmd, h->shared_color_out.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_COMMON);

    if (FAILED(cmd->Close())) return 0;
    ID3D12CommandList* lists[] = {cmd};
    h->queue->ExecuteCommandLists(1, lists);
    h->wait_gpu();
    ++h->frame_id;
    return 1;
}

void mdt_fsr_dx12_destroy(void* handle_ptr) {
    if (!handle_ptr) return;
    auto* h = static_cast<FsrDx12Handle*>(handle_ptr);
    h->wait_gpu();
    if (h->fg_ctx) h->fns.DestroyContext(&h->fg_ctx, nullptr);
    if (h->sr_ctx) h->fns.DestroyContext(&h->sr_ctx, nullptr);
    if (h->fence_evt) CloseHandle(h->fence_evt);
    delete h;
}

// ============================================================================
// Intel XeSS-FG MFG Unlock (3x / 4x on non-Intel GPUs, e.g. AMD RX 9070 XT)
// Transactional in-memory patch U1-U5 ported from OptiScalerDp4aUnlock / Veyra
// for audited libxess_fg.dll (1.3.1.78 / XeSS 3.0.2, 22,957,432 bytes).
// Runs strictly inside isolated --mdt-fg-worker (0% EAC risk, never touches disk).
// ============================================================================
namespace {

struct XessMfgPatchSpec {
    const char* name;
    uint32_t rva;
    const uint8_t* expected;
    uint32_t size;
    const uint8_t* replacement;
    int32_t imm_offset; // -1 = fixed bytes, >=0 = little-endian u32 slot
};

constexpr uint32_t kXessKnownTimeDateStamp = 0x69CB0F4Du;
constexpr uint32_t kXessKnownSizeOfImage   = 0x015ED000u;

const uint8_t kU1Old[] = {0x0F, 0x85, 0xCC, 0x00, 0x00, 0x00};
const uint8_t kU1New[] = {0xE9, 0xCD, 0x00, 0x00, 0x00, 0x90};
const uint8_t kU2Old[] = {0x74, 0x09};
const uint8_t kU2New[] = {0xEB, 0x06};
const uint8_t kU3Old[] = {0xBB, 0x03, 0x00, 0x00, 0x00};
const uint8_t kU3New[] = {0xBB, 0x00, 0x00, 0x00, 0x00};
const uint8_t kU4Old[] = {0xC7, 0x87, 0x6C, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00};
const uint8_t kU4New[] = {0xC7, 0x87, 0x6C, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00};
const uint8_t kU5Old[] = {0xB8, 0x01, 0x00, 0x00, 0x00};
const uint8_t kU5New[] = {0xB8, 0x00, 0x00, 0x00, 0x00};

const XessMfgPatchSpec kXessMfgPatches[] = {
    {"U1/frame-count-fallback", 0x20DA4F, kU1Old, sizeof(kU1Old), kU1New, -1},
    {"U2/model-downgrade",      0x1A5DE4, kU2Old, sizeof(kU2Old), kU2New, -1},
    {"U3/default-ceiling",      0x1A517D, kU3Old, sizeof(kU3Old), kU3New,  1},
    {"U4/override-clamp",       0x1A45C2, kU4Old, sizeof(kU4Old), kU4New,  6},
    {"U5/reported-maximum",     0x20973B, kU5Old, sizeof(kU5Old), kU5New,  1},
};

struct XessAppliedPatch {
    uint8_t* addr = nullptr;
    uint8_t orig[16]{};
    uint32_t size = 0;
};

std::mutex g_xess_unlock_mtx;
std::vector<XessAppliedPatch> g_xess_applied;

bool xess_write_verified(uint8_t* addr, const uint8_t* bytes, uint32_t size) {
    DWORD old_prot = 0;
    if (!VirtualProtect(addr, size, PAGE_EXECUTE_READWRITE, &old_prot)) return false;
    std::memcpy(addr, bytes, size);
    FlushInstructionCache(GetCurrentProcess(), addr, size);
    VirtualProtect(addr, size, old_prot, &old_prot);
    return std::memcmp(addr, bytes, size) == 0;
}

void xess_mfg_unlock_release() {
    std::lock_guard<std::mutex> lk(g_xess_unlock_mtx);
    for (auto it = g_xess_applied.rbegin(); it != g_xess_applied.rend(); ++it) {
        xess_write_verified(it->addr, it->orig, it->size);
    }
    g_xess_applied.clear();
}

// Applies U1-U5 in-memory to unlock 3x (generated_frames=2) or 4x (generated_frames=3).
// Returns true if patched (or stock 2x requested), false if DLL build does not match.
bool xess_mfg_unlock_apply(HMODULE mod, uint32_t generated_frames) {
    // Always restore any prior patch first so switching 3x <-> 4x <-> 2x is clean
    xess_mfg_unlock_release();
    if (!mod || generated_frames <= 1) return true;
    if (generated_frames > 3) generated_frames = 3;

    std::lock_guard<std::mutex> lk(g_xess_unlock_mtx);
    auto* base = reinterpret_cast<uint8_t*>(mod);
    auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
    if (dos->e_magic != IMAGE_DOS_SIGNATURE || dos->e_lfanew <= 0 || dos->e_lfanew > 0x1000) return false;
    auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE) return false;
    if (nt->FileHeader.TimeDateStamp != kXessKnownTimeDateStamp ||
        nt->OptionalHeader.SizeOfImage != kXessKnownSizeOfImage) {
        return false;
    }

    const IMAGE_SECTION_HEADER* text = nullptr;
    const auto* sec = IMAGE_FIRST_SECTION(nt);
    for (WORD i = 0; i < nt->FileHeader.NumberOfSections; ++i, ++sec) {
        char nm[9]{};
        std::memcpy(nm, sec->Name, 8);
        if (std::strcmp(nm, ".text") == 0) {
            text = sec;
            break;
        }
    }
    if (!text) return false;
    const uint32_t text_start = text->VirtualAddress;
    const uint32_t text_end = text_start + text->Misc.VirtualSize;

    // 1. Validate ALL 5 sites before writing a single byte (transactional)
    struct Plan {
        uint8_t* addr;
        uint8_t orig[16];
        uint8_t bytes[16];
        uint32_t size;
    };
    std::vector<Plan> plans;
    for (const auto& p : kXessMfgPatches) {
        if (p.rva < text_start || p.rva + p.size > text_end) return false;
        uint8_t* dst = base + p.rva;
        if (std::memcmp(dst, p.expected, p.size) != 0) return false;
        Plan pl{};
        pl.addr = dst;
        pl.size = p.size;
        std::memcpy(pl.orig, p.expected, p.size);
        std::memcpy(pl.bytes, p.replacement, p.size);
        if (p.imm_offset >= 0) {
            pl.bytes[p.imm_offset + 0] = static_cast<uint8_t>(generated_frames & 0xFF);
            pl.bytes[p.imm_offset + 1] = static_cast<uint8_t>((generated_frames >> 8) & 0xFF);
            pl.bytes[p.imm_offset + 2] = static_cast<uint8_t>((generated_frames >> 16) & 0xFF);
            pl.bytes[p.imm_offset + 3] = static_cast<uint8_t>((generated_frames >> 24) & 0xFF);
        }
        plans.push_back(pl);
    }

    // 2. Write and verify all 5 patches (rollback on any failure)
    for (const auto& pl : plans) {
        if (!xess_write_verified(pl.addr, pl.bytes, pl.size)) {
            for (auto it = g_xess_applied.rbegin(); it != g_xess_applied.rend(); ++it) {
                xess_write_verified(it->addr, it->orig, it->size);
            }
            g_xess_applied.clear();
            return false;
        }
        XessAppliedPatch rec{};
        rec.addr = pl.addr;
        std::memcpy(rec.orig, pl.orig, pl.size);
        rec.size = pl.size;
        g_xess_applied.push_back(rec);
    }
    return true;
}

// ============================================================================
// Intel XeSS-FG 3x/4x Burst Pacing (full 3-hook port of OptiScalerDp4aUnlock
// master `OptiScaler/proxies/XeFGPacing.h` for libxess_fg.dll 1.3.1.78):
//   Hook 1: 0x25C0 -> 0x21F730 (Present)   — paces burst loop + last frame
//   Hook 2: 0x3100 -> 0x21EE30 (Scheduler) — routes every generated frame 1..count-1
//   Hook 3: 0x3430 -> 0x224B30 (Timestamp) — repairs stale base & min() clamp
//   Plus: RenderTimeMs() breaks the self-locking frameRenderTime feedback loop.
// All 3 thunks are 16-byte slots (5-byte E9 + 11 bytes of 0xCC) verified before
// patching and cleanly restored on release; disk DLL is never modified.
// ============================================================================
constexpr uint32_t kXessPresentThunkRva = 0x25C0u;
constexpr uint32_t kXessNativePresentRva = 0x21F730u;
constexpr uint32_t kXessSchedThunkRva = 0x3100u;
constexpr uint32_t kXessSchedFnRva = 0x21EE30u;
constexpr uint32_t kXessTimestampThunkRva = 0x3430u;
constexpr uint32_t kXessTimestampFnRva = 0x224B30u;
constexpr uint32_t kXessRingSnapFnRva = 0x224CF0u;
constexpr uint32_t kXessPacedCallerRva = 0x2202EDu;
constexpr uint32_t kXessLastCallerRva = 0x220467u;
constexpr uint32_t kXessBurstGateOffset = 0xC0u;
constexpr uint32_t kXessBurstLimiterField = 0x28u;
constexpr uint32_t kXessSchedLimiterOffset = 0x340u;
constexpr uint32_t kXessSchedEnableOffset = 0x341u;
constexpr uint32_t kXessRingOffset = 0x168u;
constexpr uint32_t kXessRingMeasuredOffset = 0x1B8u;
constexpr uint32_t kXessThunkSize = 16u;

constexpr uint8_t kXessPresentThunkExpected[kXessThunkSize] = {
    0xE9, 0x6B, 0xD1, 0x21, 0x00, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC,
};
constexpr uint8_t kXessSchedThunkExpected[kXessThunkSize] = {
    0xE9, 0x2B, 0xBD, 0x21, 0x00, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC,
};
constexpr uint8_t kXessTimestampThunkExpected[kXessThunkSize] = {
    0xE9, 0xFB, 0x16, 0x22, 0x00, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC,
};

using XessPresentFn = int64_t (*)(void*, uint32_t, uint32_t, uint64_t, void*, void*, uint64_t);
using XessSchedFn = bool (*)(void*, void*, uint8_t, void*, uint32_t);
using XessRingSnapFn = void* (*)(void*, void*);
using XessTimestampFn = void* (*)(void*, int64_t*, void*, void*, uint32_t, uint32_t);

struct XessPacingState {
    std::mutex mtx;
    bool installed = false;
    bool present_hooked = false;
    bool sched_hooked = false;
    bool ts_hooked = false;
    uint8_t* base = nullptr;

    XessPresentFn native = nullptr;
    XessSchedFn sched_native = nullptr;
    XessRingSnapFn ring_snap = nullptr;
    XessTimestampFn ts_native = nullptr;

    LARGE_INTEGER freq{};
    std::array<int64_t, 15> samples{};
    int32_t sample_count = 0;
    int32_t sample_pos = 0;
    int64_t last_burst_qpc = 0;
    int64_t period_ns = 0;
    int64_t interval_qpc = 0;
    int64_t target_qpc = 0;
    int64_t paced_frames = 0;
    int64_t paced_bursts = 0;
    bool logged_first_burst = false;

    int32_t sched_logged = 0;
    uint64_t sched_last_index = ~0ull;
    int64_t sched_calls = 0;
    int64_t sched_refused = 0;
    int64_t sched_wait_qpc = 0;
    int64_t last_multiplier = 0;

    int64_t burst_block_qpc = 0;
    int64_t render_time_ns = 0;
    double fed_frame_time_ms = 0.0;

    uint8_t* ring = nullptr;
    int64_t next_deadline_ns = 0;
    int64_t burst_step_ns = 0;
    uint32_t last_ts_index = 0;
    uint32_t last_ts_count_plus1 = 0;
    int64_t ts_calls = 0;
    int64_t ts_rebased = 0;
    int64_t ts_clamped = 0;

    int64_t last_paced_qpc = 0;
    int64_t gap_sum_qpc = 0;
    int64_t gap_min_qpc = 0;
    int64_t gap_max_qpc = 0;
    int32_t gap_count = 0;
    int64_t stats_deadline = 0;
};

XessPacingState& xess_pacing_state() {
    static XessPacingState s;
    return s;
}

inline int64_t xess_ns_from_qpc(const XessPacingState& s, int64_t delta) {
    return s.freq.QuadPart > 0 ? (delta * 1000000000LL) / s.freq.QuadPart : 0;
}

inline int64_t xess_qpc_from_ns(const XessPacingState& s, int64_t ns) {
    return s.freq.QuadPart > 0 ? (ns * s.freq.QuadPart) / 1000000000LL : 0;
}

inline double xess_ms_from_qpc(const XessPacingState& s, int64_t qpc) {
    return s.freq.QuadPart > 0 ? (qpc * 1000.0) / double(s.freq.QuadPart) : 0.0;
}

inline bool xess_scheduler_usable(void* ctx) {
    const auto* ctx_bytes = static_cast<const uint8_t*>(ctx);
    return ctx_bytes[kXessSchedLimiterOffset] == 0 && ctx_bytes[kXessSchedEnableOffset] != 0;
}

void xess_reset_stats(XessPacingState& s, int64_t now_qpc) {
    s.gap_sum_qpc = 0;
    s.gap_min_qpc = 0;
    s.gap_max_qpc = 0;
    s.gap_count = 0;
    s.stats_deadline = now_qpc + xess_qpc_from_ns(s, 5000000000LL);
}

void xess_report_stats(const XessPacingState& s, int64_t multiplier) {
    if (s.gap_count <= 0) return;
    std::fprintf(stderr,
        "[MDT-FG] XeFG pacing: %lldX, real %.2f ms (%.1f fps), target %.2f ms/frame | "
        "gap %.2f avg / %.2f min / %.2f max ms (%d frames) | "
        "sched %lld calls (%lld refused, %.2f ms avg) | "
        "deadlines %lld (%lld rebased, %lld clamped) | render-est %.2f ms, fed %.2f ms\n",
        static_cast<long long>(multiplier),
        s.period_ns / 1000000.0,
        s.period_ns > 0 ? 1e9 / double(s.period_ns) : 0.0,
        xess_ms_from_qpc(s, s.interval_qpc),
        xess_ms_from_qpc(s, s.gap_sum_qpc / s.gap_count),
        xess_ms_from_qpc(s, s.gap_min_qpc),
        xess_ms_from_qpc(s, s.gap_max_qpc),
        s.gap_count,
        static_cast<long long>(s.sched_calls),
        static_cast<long long>(s.sched_refused),
        s.sched_calls > 0 ? xess_ms_from_qpc(s, s.sched_wait_qpc / s.sched_calls) : 0.0,
        static_cast<long long>(s.ts_calls),
        static_cast<long long>(s.ts_rebased),
        static_cast<long long>(s.ts_clamped),
        s.render_time_ns / 1000000.0,
        s.fed_frame_time_ms);
}

void xess_record_gap(XessPacingState& s, int64_t end_qpc) {
    if (s.last_paced_qpc != 0) {
        const int64_t gap = end_qpc - s.last_paced_qpc;
        s.gap_sum_qpc += gap;
        if (s.gap_count == 0 || gap < s.gap_min_qpc) s.gap_min_qpc = gap;
        if (gap > s.gap_max_qpc) s.gap_max_qpc = gap;
        s.gap_count++;
    }
    s.last_paced_qpc = end_qpc;
    if (s.stats_deadline == 0) {
        xess_reset_stats(s, end_qpc);
    } else if (end_qpc >= s.stats_deadline) {
        xess_report_stats(s, s.last_multiplier);
        xess_reset_stats(s, end_qpc);
    }
}

void xess_push_period(XessPacingState& s, int64_t ns) {
    if (ns <= 0) return;
    s.samples[size_t(s.sample_pos)] = ns;
    s.sample_pos = (s.sample_pos + 1) % int32_t(s.samples.size());
    if (s.sample_count < int32_t(s.samples.size())) s.sample_count++;
    auto sorted = s.samples;
    std::sort(sorted.begin(), sorted.begin() + s.sample_count);
    s.period_ns = sorted[size_t(s.sample_count / 2)];
}

void xess_note_frame(XessPacingState& s, uint64_t index, uint64_t count, int64_t now_qpc) {
    if (index > 1) return;
    if (s.last_burst_qpc != 0) {
        xess_push_period(s, xess_ns_from_qpc(s, now_qpc - s.last_burst_qpc));
    }
    if (s.period_ns > 0) {
        const int64_t block_ns = xess_ns_from_qpc(s, s.burst_block_qpc);
        s.render_time_ns = s.period_ns > block_ns ? (s.period_ns - block_ns) : 0;
    }
    s.burst_block_qpc = 0;
    s.last_burst_qpc = now_qpc;
    s.paced_bursts++;
    if (s.period_ns > 0 && s.freq.QuadPart > 0) {
        s.interval_qpc = xess_qpc_from_ns(s, s.period_ns / (static_cast<int64_t>(count) + 1));
    }
}

double xess_pacing_render_time_ms() {
    auto& s = xess_pacing_state();
    return (s.installed && s.render_time_ns > 0) ? (s.render_time_ns / 1000000.0) : 0.0;
}

void xess_pacing_note_fed_frame_time(double ms) {
    xess_pacing_state().fed_frame_time_ms = ms;
}

void xess_wait_until(const XessPacingState& s, int64_t target_qpc) {
    LARGE_INTEGER now{};
    QueryPerformanceCounter(&now);
    const int64_t yield_below = xess_qpc_from_ns(s, 200000); // 200 us
    while (now.QuadPart < target_qpc) {
        if ((target_qpc - now.QuadPart) > yield_below) Sleep(0);
        else YieldProcessor();
        QueryPerformanceCounter(&now);
    }
}

void xess_pace_fallback(XessPacingState& s, uint64_t index, uint64_t count) {
    const int64_t multiplier = static_cast<int64_t>(count) + 1;
    if (multiplier <= 2) return;
    LARGE_INTEGER now{};
    QueryPerformanceCounter(&now);
    xess_note_frame(s, index, count, now.QuadPart);
    if (index <= 1) {
        if (s.period_ns <= 0 || s.interval_qpc <= 0) return;
        s.target_qpc = now.QuadPart + s.interval_qpc;
        if (!s.logged_first_burst) {
            s.logged_first_burst = true;
            std::fprintf(stderr, "[MDT-FG] XeFG pacing (wall-clock): %lldX, real %.3f ms -> %.3f ms/frame\n",
                static_cast<long long>(multiplier),
                s.period_ns / 1000000.0,
                (s.period_ns / multiplier) / 1000000.0);
        }
    } else {
        if (s.interval_qpc <= 0) return;
        s.target_qpc += s.interval_qpc;
    }
    const int64_t latest = now.QuadPart + xess_qpc_from_ns(s, s.period_ns);
    if (s.target_qpc > latest) s.target_qpc = latest;
    xess_wait_until(s, s.target_qpc);
    s.paced_frames++;
    LARGE_INTEGER end{};
    QueryPerformanceCounter(&end);
    xess_record_gap(s, end.QuadPart);
}

void xess_schedule_frame(XessPacingState& s, void* ctx, uint8_t* burst, uint64_t index) {
    if (!s.sched_native || !s.ring_snap) return;
    s.ring = reinterpret_cast<uint8_t*>(ctx) + kXessRingOffset;
    alignas(16) uint8_t timing[0x20]{};
    s.ring_snap(s.ring, timing);
    const uint8_t gate = burst[kXessBurstGateOffset] & 1;
    const uint64_t count = *reinterpret_cast<uint64_t*>(burst + 8);

    LARGE_INTEGER before{};
    QueryPerformanceCounter(&before);
    xess_note_frame(s, index, count, before.QuadPart);

    const bool scheduled = s.sched_native(ctx, burst, gate, timing, static_cast<uint32_t>(index));

    LARGE_INTEGER after{};
    QueryPerformanceCounter(&after);
    s.sched_calls++;
    if (!scheduled) s.sched_refused++;
    s.sched_wait_qpc += (after.QuadPart - before.QuadPart);
    s.burst_block_qpc += (after.QuadPart - before.QuadPart);

    if (s.sched_logged < 6 && index != s.sched_last_index) {
        s.sched_last_index = index;
        s.sched_logged++;
        std::fprintf(stderr,
            "[MDT-FG] XeFG pacing: frame %llu/%llu -> %s in %.3f ms (ctx+340=%u ctx+341=%u, ring %llu samples, median %llu)\n",
            static_cast<unsigned long long>(index),
            static_cast<unsigned long long>(count + 1),
            scheduled ? "scheduled" : "REFUSED",
            xess_ms_from_qpc(s, after.QuadPart - before.QuadPart),
            unsigned(reinterpret_cast<uint8_t*>(ctx)[kXessSchedLimiterOffset]),
            unsigned(reinterpret_cast<uint8_t*>(ctx)[kXessSchedEnableOffset]),
            static_cast<unsigned long long>(*reinterpret_cast<uint64_t*>(timing)),
            static_cast<unsigned long long>(*reinterpret_cast<uint64_t*>(timing + 8)));
    }
    xess_record_gap(s, after.QuadPart);
}

inline bool xess_provider_paces_last_frame(void* ctx, const uint8_t* burst, uint64_t count) {
    if (count <= 2) return false;
    const auto* ctx_bytes = static_cast<const uint8_t*>(ctx);
    return ctx_bytes[kXessSchedLimiterOffset] != 0 &&
           *reinterpret_cast<const uint32_t*>(burst + kXessBurstLimiterField) == 0;
}

void xess_try_pace(void* ctx, void* arg5, void* arg6, uint64_t arg7, bool is_last) {
    if (!arg5) return;
    const uint8_t flag = static_cast<uint8_t>(arg7);
    if ((flag == 1) == is_last) return;
    auto* burst = reinterpret_cast<uint8_t*>(arg5) - 0x38;
    const uint64_t count = *reinterpret_cast<uint64_t*>(burst + 8);
    if (count < 1 || count > 5) return;

    auto& s = xess_pacing_state();
    s.last_multiplier = static_cast<int64_t>(count) + 1;

    uint64_t index = count;
    if (!is_last) {
        auto* frames = *reinterpret_cast<uint8_t**>(burst);
        if (!frames || reinterpret_cast<uint8_t*>(arg6) < frames) return;
        const uint64_t offset = reinterpret_cast<uint8_t*>(arg6) - frames;
        if ((offset % 8) != 0) return;
        index = offset / 8;
        if (index < 1 || index >= count) return;
    }

    if (s.sched_native != nullptr && xess_scheduler_usable(ctx)) {
        if (!is_last) {
            xess_schedule_frame(s, ctx, burst, index);
        }
        return;
    }

    if (is_last && xess_provider_paces_last_frame(ctx, burst, count)) return;
    xess_pace_fallback(s, index, count);
}

int64_t xess_present_detour(void* ctx, uint32_t a2, uint32_t a3, uint64_t a4, void* arg5, void* arg6, uint64_t arg7) {
    auto& s = xess_pacing_state();
    if (s.installed && s.base) {
        auto* caller = static_cast<uint8_t*>(_ReturnAddress());
        if (caller == s.base + kXessPacedCallerRva) {
            xess_try_pace(ctx, arg5, arg6, arg7, false);
        } else if (caller == s.base + kXessLastCallerRva) {
            xess_try_pace(ctx, arg5, arg6, arg7, true);
        }
    }
    return s.native(ctx, a2, a3, a4, arg5, arg6, arg7);
}

bool xess_sched_forwarder(void* ctx, void* burst, uint8_t gate, void* timing, uint32_t index) {
    auto& s = xess_pacing_state();
    return s.sched_native != nullptr && s.sched_native(ctx, burst, gate, timing, index);
}

void* xess_ts_detour(void* a1, int64_t* out, void* lookup, void* timing, uint32_t index, uint32_t count_plus1) {
    auto& s = xess_pacing_state();
    void* const result = s.ts_native(a1, out, lookup, timing, index, count_plus1);
    if (!out || !timing || index == 0 || index > 5 || count_plus1 < 2) return result;

    const int64_t median = *reinterpret_cast<const int64_t*>(reinterpret_cast<const uint8_t*>(timing) + 8);
    const int64_t unit = median / static_cast<int64_t>(count_plus1);
    if (unit <= 0) return result;

    s.ts_calls++;
    const bool fresh = (index == 1) || (index <= s.last_ts_index) || (count_plus1 != s.last_ts_count_plus1);
    if (fresh) {
        int64_t native_unit = unit;
        if (s.ring != nullptr) {
            float f = *reinterpret_cast<const float*>(s.ring + kXessRingMeasuredOffset);
            if (!(f >= 0.125f) || f > 500.0f) f = 500.0f;
            const int64_t f_ns = static_cast<int64_t>(f * 1000000.0f);
            const int64_t clamped_unit = f_ns / static_cast<int64_t>(count_plus1);
            if (clamped_unit < native_unit) {
                native_unit = clamped_unit;
                s.ts_clamped++;
            }
        }
        s.next_deadline_ns = *out + static_cast<int64_t>(index) * (unit - native_unit);
        s.burst_step_ns = unit;
        s.ts_rebased++;
    } else {
        s.next_deadline_ns += s.burst_step_ns;
    }
    s.last_ts_index = index;
    s.last_ts_count_plus1 = count_plus1;
    *out = s.next_deadline_ns;
    return result;
}

bool xess_hook_thunk16(uint8_t* base, uint32_t rva, uint32_t target_rva,
                       const uint8_t* expected, void* detour, void** native_out) {
    uint8_t* thunk = base + rva;
    if (std::memcmp(thunk, expected, kXessThunkSize) != 0) return false;
    uint8_t replacement[kXessThunkSize] = {
        0xFF, 0x25, 0x00, 0x00, 0x00, 0x00,
        0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC,
    };
    const uint64_t target = reinterpret_cast<uint64_t>(detour);
    std::memcpy(replacement + 6, &target, sizeof(target));
    if (!xess_write_verified(thunk, replacement, kXessThunkSize)) return false;
    if (native_out) *native_out = base + target_rva;
    return true;
}

void xess_pacing_release() {
    auto& s = xess_pacing_state();
    std::lock_guard<std::mutex> lk(s.mtx);
    if (!s.installed) return;
    s.installed = false;
    if (s.base) {
        if (s.ts_hooked) {
            xess_write_verified(s.base + kXessTimestampThunkRva, kXessTimestampThunkExpected, kXessThunkSize);
            s.ts_hooked = false;
        }
        if (s.sched_hooked) {
            xess_write_verified(s.base + kXessSchedThunkRva, kXessSchedThunkExpected, kXessThunkSize);
            s.sched_hooked = false;
        }
        if (s.present_hooked) {
            xess_write_verified(s.base + kXessPresentThunkRva, kXessPresentThunkExpected, kXessThunkSize);
            s.present_hooked = false;
        }
    }
    s.native = nullptr;
    s.sched_native = nullptr;
    s.ring_snap = nullptr;
    s.ts_native = nullptr;
    s.ring = nullptr;
    s.base = nullptr;
}

bool xess_pacing_install(HMODULE mod, uint32_t generated_frames) {
    if (!mod || generated_frames < 2) return false;
    auto& s = xess_pacing_state();
    std::lock_guard<std::mutex> lk(s.mtx);
    if (s.installed) return true;

    auto* base = reinterpret_cast<uint8_t*>(mod);
    auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
    if (dos->e_magic != IMAGE_DOS_SIGNATURE || dos->e_lfanew <= 0 || dos->e_lfanew > 0x1000) return false;
    auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE ||
        nt->FileHeader.TimeDateStamp != kXessKnownTimeDateStamp ||
        nt->OptionalHeader.SizeOfImage != kXessKnownSizeOfImage) {
        return false;
    }

    QueryPerformanceFrequency(&s.freq);
    if (s.freq.QuadPart <= 0) return false;

    s.base = base;
    s.samples.fill(0);
    s.sample_count = 0;
    s.sample_pos = 0;
    s.last_burst_qpc = 0;
    s.period_ns = 0;
    s.interval_qpc = 0;
    s.target_qpc = 0;
    s.paced_frames = 0;
    s.paced_bursts = 0;
    s.logged_first_burst = false;
    s.sched_logged = 0;
    s.sched_last_index = ~0ull;
    s.sched_calls = 0;
    s.sched_refused = 0;
    s.sched_wait_qpc = 0;
    s.last_multiplier = 0;
    s.burst_block_qpc = 0;
    s.render_time_ns = 0;
    s.fed_frame_time_ms = 0.0;
    s.ring = nullptr;
    s.next_deadline_ns = 0;
    s.burst_step_ns = 0;
    s.last_ts_index = 0;
    s.last_ts_count_plus1 = 0;
    s.ts_calls = 0;
    s.ts_rebased = 0;
    s.ts_clamped = 0;
    s.last_paced_qpc = 0;
    xess_reset_stats(s, 0);

    // Hook 1: Present thunk (0x25C0 -> 0x21F730)
    void* native = nullptr;
    s.native = reinterpret_cast<XessPresentFn>(base + kXessNativePresentRva);
    if (!xess_hook_thunk16(base, kXessPresentThunkRva, kXessNativePresentRva,
                           kXessPresentThunkExpected, reinterpret_cast<void*>(&xess_present_detour), &native)) {
        s.native = nullptr;
        s.base = nullptr;
        return false;
    }
    s.native = reinterpret_cast<XessPresentFn>(native);
    s.ring_snap = reinterpret_cast<XessRingSnapFn>(base + kXessRingSnapFnRva);
    s.present_hooked = true;
    s.installed = true;

    // Hook 2: Provider scheduler thunk (0x3100 -> 0x21EE30)
    s.sched_native = reinterpret_cast<XessSchedFn>(base + kXessSchedFnRva);
    if (xess_hook_thunk16(base, kXessSchedThunkRva, kXessSchedFnRva,
                          kXessSchedThunkExpected, reinterpret_cast<void*>(&xess_sched_forwarder), &native)) {
        s.sched_native = reinterpret_cast<XessSchedFn>(native);
        s.sched_hooked = true;
    } else {
        s.sched_native = nullptr;
    }

    // Hook 3: Deadline / Timestamp thunk (0x3430 -> 0x224B30) — fixes stale base & min() clamp!
    s.ts_native = reinterpret_cast<XessTimestampFn>(base + kXessTimestampFnRva);
    if (s.sched_native != nullptr &&
        xess_hook_thunk16(base, kXessTimestampThunkRva, kXessTimestampFnRva,
                          kXessTimestampThunkExpected, reinterpret_cast<void*>(&xess_ts_detour), &native)) {
        s.ts_native = reinterpret_cast<XessTimestampFn>(native);
        s.ts_hooked = true;
    } else {
        s.ts_native = nullptr;
    }

    std::fprintf(stderr, "[MDT-FG] XeFG Pacing hooks: Present=%d Sched=%d DeadlineRepair=%d\n",
        int(s.present_hooked), int(s.sched_hooked), int(s.ts_hooked));
    return true;
}

} // namespace

// ============================================================================
// Intel XeSS-FG (2x / 3x / 4x) + XeLL DX12 SwapChain Presenter
// Uses NeuralFX/runtimes/intel/xess/libxess_fg.dll + libxell.dll (0% EAC risk).
// ============================================================================
struct XessFgHandle {
    HMODULE ll_dll = nullptr;
    HMODULE fg_dll = nullptr;
    ComPtr<ID3D12Device> device;
    ComPtr<ID3D12CommandQueue> queue;
    ComPtr<ID3D12CommandAllocator> alloc;
    ComPtr<ID3D12GraphicsCommandList> cmd;
    ComPtr<ID3D12Fence> fence;
    HANDLE fence_evt = nullptr;
    uint64_t fence_val = 0;

    ComPtr<IDXGISwapChain3> swapchain;
    ComPtr<ID3D12Resource> shared_color_in;
    ComPtr<ID3D12Resource> shared_motion_in;
    ComPtr<ID3D12Resource> motion_work;
    ComPtr<ID3D12Resource> depth_const;

    xell_context_handle_t ll = nullptr;
    xefg_swapchain_handle_t fg = nullptr;

    decltype(&xefgSwapChainD3D12CreateContext) create_ctx_fn = nullptr;
    decltype(&xefgSwapChainGetProperties) get_props_fn = nullptr;
    decltype(&xefgSwapChainD3D12GetProperties) get_d3d12_props_fn = nullptr;
    decltype(&xefgSwapChainSetNumInterpolatedFrames) set_num_interp_fn = nullptr;
    decltype(&xefgSwapChainD3D12InitFromSwapChainDesc) init_sc_fn = nullptr;
    decltype(&xefgSwapChainD3D12GetSwapChainPtr) get_sc_ptr_fn = nullptr;
    decltype(&xefgSwapChainD3D12TagFrameResource) tag_res_fn = nullptr;
    decltype(&xefgSwapChainTagFrameConstants) tag_const_fn = nullptr;
    decltype(&xefgSwapChainSetEnabled) set_enabled_fn = nullptr;
    decltype(&xefgSwapChainSetPresentId) set_present_id_fn = nullptr;
    decltype(&xefgSwapChainGetLastPresentStatus) get_status_fn = nullptr;
    decltype(&xefgSwapChainSetLatencyReduction) set_ll_fn = nullptr;
    decltype(&xefgSwapChainSetLoggingCallback) set_log_fn = nullptr;
    decltype(&xefgSwapChainDestroy) destroy_fg_fn = nullptr;

    decltype(&xellD3D12CreateContext) ll_create_fn = nullptr;
    decltype(&xellDestroyContext) ll_destroy_fn = nullptr;
    decltype(&xellSetSleepMode) ll_set_sleep_fn = nullptr;
    decltype(&xellSleep) ll_sleep_fn = nullptr;
    decltype(&xellAddMarkerData) ll_marker_fn = nullptr;

    uint32_t width = 0;
    uint32_t height = 0;
    uint32_t frame_id = 0;
    uint32_t max_interp = 1;
    uint32_t active_interp = 1;
    bool allow_tearing = false;

    void wait_gpu() {
        if (!queue || !fence || !fence_evt) return;
        const uint64_t v = ++fence_val;
        if (SUCCEEDED(queue->Signal(fence.Get(), v))) {
            if (fence->GetCompletedValue() < v) {
                if (SUCCEEDED(fence->SetEventOnCompletion(v, fence_evt))) {
                    WaitForSingleObject(fence_evt, 2000);
                }
            }
        }
    }
};

void* mdt_xess_fg_create(
    const wchar_t* runtime_dir,
    void* hwnd_ptr,
    void* shared_color_in_handle,
    void* shared_motion_in_handle,
    uint32_t width,
    uint32_t height,
    uint32_t requested_mult, // 2, 3, or 4
    int32_t low_latency,
    uint32_t* out_max_mult,
    char* err_buf,
    uint32_t err_cap
) {
    if (!runtime_dir || !hwnd_ptr || !shared_color_in_handle || !shared_motion_in_handle || width < 64 || height < 64) {
        set_err(err_buf, err_cap, "Parámetros inválidos para Intel XeSS-FG");
        return nullptr;
    }

    auto* h = new XessFgHandle();
    h->width = width;
    h->height = height;

    auto cleanup_fail = [&](const char* msg) -> void* {
        set_err(err_buf, err_cap, msg);
        h->wait_gpu();
        h->swapchain.Reset();
        if (h->fg && h->destroy_fg_fn) h->destroy_fg_fn(h->fg);
        if (h->ll && h->ll_destroy_fn) h->ll_destroy_fn(h->ll);
        xess_pacing_release();
        xess_mfg_unlock_release();
        if (h->fence_evt) CloseHandle(h->fence_evt);
        if (h->fg_dll) FreeLibrary(h->fg_dll);
        if (h->ll_dll) FreeLibrary(h->ll_dll);
        delete h;
        return nullptr;
    };

    std::filesystem::path root(runtime_dir);
    auto load_abs = [&](const wchar_t* name) -> HMODULE {
        auto p = std::filesystem::absolute(root / name);
        return LoadLibraryExW(p.c_str(), nullptr,
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    };
    h->ll_dll = load_abs(L"libxell.dll");
    h->fg_dll = load_abs(L"libxess_fg.dll");
    if (!h->ll_dll || !h->fg_dll) {
        return cleanup_fail("No se encontraron libxell.dll / libxess_fg.dll en NeuralFX/runtimes/intel/xess");
    }

    // Apply OptiScalerDp4aUnlock (U1-U5) + XessPacing in-memory when 3x or 4x MFG is requested!
    const uint32_t req_gen_unlock = requested_mult > 1 ? (requested_mult - 1) : 1;
    if (req_gen_unlock > 1) {
        const bool unlocked = xess_mfg_unlock_apply(h->fg_dll, req_gen_unlock);
        const bool paced = unlocked ? xess_pacing_install(h->fg_dll, req_gen_unlock) : false;
        std::fprintf(stderr, "[MDT-FG] XeSS MFG Unlock (%ux, gen=%u): %s | Pacing: %s\n",
            req_gen_unlock + 1, req_gen_unlock,
            unlocked ? "APLICADO OK (U1-U5)" : "no aplicado (fallback 2x)",
            paced ? "ACTIVO OK" : "inactivo");
    } else {
        xess_pacing_release();
        xess_mfg_unlock_release();
    }

#define LOAD_XESS(mod, field, name) \
    h->field = reinterpret_cast<decltype(h->field)>(GetProcAddress(h->mod, #name)); \
    if (!h->field) return cleanup_fail("Export faltante en Intel XeSS-FG: " #name);

    LOAD_XESS(fg_dll, create_ctx_fn, xefgSwapChainD3D12CreateContext)
    LOAD_XESS(fg_dll, get_props_fn, xefgSwapChainGetProperties)
    LOAD_XESS(fg_dll, get_d3d12_props_fn, xefgSwapChainD3D12GetProperties)
    LOAD_XESS(fg_dll, set_num_interp_fn, xefgSwapChainSetNumInterpolatedFrames)
    LOAD_XESS(fg_dll, init_sc_fn, xefgSwapChainD3D12InitFromSwapChainDesc)
    LOAD_XESS(fg_dll, get_sc_ptr_fn, xefgSwapChainD3D12GetSwapChainPtr)
    LOAD_XESS(fg_dll, tag_res_fn, xefgSwapChainD3D12TagFrameResource)
    LOAD_XESS(fg_dll, tag_const_fn, xefgSwapChainTagFrameConstants)
    LOAD_XESS(fg_dll, set_enabled_fn, xefgSwapChainSetEnabled)
    LOAD_XESS(fg_dll, set_present_id_fn, xefgSwapChainSetPresentId)
    LOAD_XESS(fg_dll, get_status_fn, xefgSwapChainGetLastPresentStatus)
    LOAD_XESS(fg_dll, set_ll_fn, xefgSwapChainSetLatencyReduction)
    h->set_log_fn = reinterpret_cast<decltype(h->set_log_fn)>(GetProcAddress(h->fg_dll, "xefgSwapChainSetLoggingCallback"));
    LOAD_XESS(fg_dll, destroy_fg_fn, xefgSwapChainDestroy)
    LOAD_XESS(ll_dll, ll_create_fn, xellD3D12CreateContext)
    LOAD_XESS(ll_dll, ll_destroy_fn, xellDestroyContext)
    LOAD_XESS(ll_dll, ll_set_sleep_fn, xellSetSleepMode)
    LOAD_XESS(ll_dll, ll_sleep_fn, xellSleep)
    LOAD_XESS(ll_dll, ll_marker_fn, xellAddMarkerData)
#undef LOAD_XESS

    ComPtr<IDXGIFactory4> factory;
    if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) {
        return cleanup_fail("CreateDXGIFactory1 falló para XeSS-FG");
    }
    if (FAILED(D3D12CreateDevice(nullptr, D3D_FEATURE_LEVEL_12_0, IID_PPV_ARGS(&h->device)))) {
        return cleanup_fail("D3D12CreateDevice falló para XeSS-FG");
    }
    D3D12_COMMAND_QUEUE_DESC qd{};
    qd.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    qd.Priority = D3D12_COMMAND_QUEUE_PRIORITY_HIGH;
    if (FAILED(h->device->CreateCommandQueue(&qd, IID_PPV_ARGS(&h->queue))) ||
        FAILED(h->device->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, IID_PPV_ARGS(&h->alloc))) ||
        FAILED(h->device->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, h->alloc.Get(), nullptr, IID_PPV_ARGS(&h->cmd))) ||
        FAILED(h->device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&h->fence)))) {
        return cleanup_fail("No se pudo crear cola/lista DX12 para XeSS-FG");
    }
    h->cmd->Close();
    h->fence_evt = CreateEventW(nullptr, FALSE, FALSE, nullptr);

    if (FAILED(h->device->OpenSharedHandle(static_cast<HANDLE>(shared_color_in_handle), IID_PPV_ARGS(&h->shared_color_in))) ||
        FAILED(h->device->OpenSharedHandle(static_cast<HANDLE>(shared_motion_in_handle), IID_PPV_ARGS(&h->shared_motion_in)))) {
        return cleanup_fail("OpenSharedHandle DX11->DX12 falló para XeSS-FG");
    }

    D3D12_HEAP_PROPERTIES hp{};
    hp.Type = D3D12_HEAP_TYPE_DEFAULT;
    auto make_tex = [&](DXGI_FORMAT fmt, ComPtr<ID3D12Resource>& out) -> bool {
        D3D12_RESOURCE_DESC d{};
        d.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
        d.Width = width;
        d.Height = height;
        d.DepthOrArraySize = 1;
        d.MipLevels = 1;
        d.Format = fmt;
        d.SampleDesc.Count = 1;
        return SUCCEEDED(h->device->CreateCommittedResource(
            &hp, D3D12_HEAP_FLAG_NONE, &d, D3D12_RESOURCE_STATE_COMMON, nullptr, IID_PPV_ARGS(&out)));
    };
    if (!make_tex(DXGI_FORMAT_R16G16_FLOAT, h->motion_work) ||
        !make_tex(DXGI_FORMAT_R32_FLOAT, h->depth_const)) {
        return cleanup_fail("No se pudieron crear texturas internas para XeSS-FG");
    }

    if (h->ll_create_fn(h->device.Get(), &h->ll) < 0 || !h->ll) {
        return cleanup_fail("xellD3D12CreateContext falló");
    }
    if (h->create_ctx_fn(h->device.Get(), &h->fg) < 0 || !h->fg) {
        return cleanup_fail("xefgSwapChainD3D12CreateContext falló");
    }
    if (h->set_log_fn) {
        auto cb = [](const char* msg, xefg_swapchain_logging_level_t lvl, void*) {
            if (msg) std::fprintf(stderr, "[XeSS-FG SDK lvl=%d] %s\n", int(lvl), msg);
        };
        h->set_log_fn(h->fg, XEFG_SWAPCHAIN_LOGGING_LEVEL_ERROR, cb, nullptr);
    }
    if (h->set_ll_fn(h->fg, h->ll) < 0) {
        return cleanup_fail("xefgSwapChainSetLatencyReduction falló");
    }
    // XeSS-FG 3.0.2 REQUIRES XeLL bLowLatencyMode == 1, otherwise xefgSwapChainSetEnabled(1)
    // fails with -15 ("Latency reduction is not enabled") and never generates frames!
    xell_sleep_params_t sleep{};
    sleep.bLowLatencyMode = 1;
    sleep.bLowLatencyBoost = low_latency ? 1 : 0;
    sleep.minimumIntervalUs = 0;
    h->ll_set_sleep_fn(h->ll, &sleep);

    xefg_swapchain_properties_t props{};
    if (h->get_props_fn(h->fg, &props) >= 0 && props.maxSupportedInterpolations > 0) {
        h->max_interp = props.maxSupportedInterpolations;
    } else {
        h->max_interp = 1;
    }
    const uint32_t req_gen = requested_mult > 1 ? (requested_mult - 1) : 1;
    h->active_interp = (req_gen <= h->max_interp) ? req_gen : h->max_interp;
    if (out_max_mult) *out_max_mult = h->max_interp + 1;

    HWND hwnd = static_cast<HWND>(hwnd_ptr);
    factory->MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER | DXGI_MWA_NO_WINDOW_CHANGES);

    ComPtr<IDXGIFactory5> f5;
    BOOL tearing = FALSE;
    if (SUCCEEDED(factory.As(&f5)) && SUCCEEDED(f5->CheckFeatureSupport(DXGI_FEATURE_PRESENT_ALLOW_TEARING, &tearing, sizeof(tearing)))) {
        h->allow_tearing = (tearing != FALSE);
    }

    DXGI_SWAP_CHAIN_DESC1 scd{};
    scd.Width = width;
    scd.Height = height;
    scd.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    scd.SampleDesc.Count = 1;
    scd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    scd.BufferCount = 3;
    scd.Scaling = DXGI_SCALING_STRETCH;
    scd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    scd.AlphaMode = DXGI_ALPHA_MODE_IGNORE;
    scd.Flags = h->allow_tearing ? DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING : 0;

    xefg_swapchain_d3d12_init_params_t init{};
    init.maxInterpolatedFrames = h->active_interp;
    init.uiMode = XEFG_SWAPCHAIN_UI_MODE_AUTO;
    xefg_swapchain_properties_t sc_props{};
    if (h->get_d3d12_props_fn(h->fg, &init, scd.Width, scd.Height, scd.Format, &sc_props) < 0) {
        return cleanup_fail("xefgSwapChainD3D12GetProperties falló");
    }
    if (h->init_sc_fn(h->fg, hwnd, &scd, nullptr, h->queue.Get(), factory.Get(), &init) < 0) {
        return cleanup_fail("xefgSwapChainD3D12InitFromSwapChainDesc falló");
    }
    const auto r_num = h->set_num_interp_fn(h->fg, h->active_interp);
    if (h->get_sc_ptr_fn(h->fg, __uuidof(IDXGISwapChain3), reinterpret_cast<void**>(h->swapchain.GetAddressOf())) < 0 || !h->swapchain) {
        return cleanup_fail("xefgSwapChainD3D12GetSwapChainPtr falló");
    }
    const auto r_en = h->set_enabled_fn(h->fg, 1);
    std::fprintf(stderr, "[MDT-FG] XeSS-FG init OK: max_interp=%u active_interp=%u setNum=%d setEn=%d tearing=%d\n",
        unsigned(h->max_interp), unsigned(h->active_interp), int(r_num), int(r_en), int(h->allow_tearing));
    return static_cast<void*>(h);
}

// Presents 1 real frame through Intel XeSS-FG SwapChain (which generates active_interp intermediate frames!).
// Returns total frames presented in this call (e.g. 2 for 2x, 3 for 3x, 4 for 4x), or 0 on error.
int32_t mdt_xess_fg_present(
    void* handle_ptr,
    float elapsed_ms,
    int32_t use_vsync
) {
    if (!handle_ptr) return 0;
    auto* h = static_cast<XessFgHandle*>(handle_ptr);
    if (!h->swapchain || !h->fg || !h->ll) return 0;

    const uint32_t id = ++h->frame_id;
    // XeLL contract requires xellSleep(ll, id) every frame to open the cycle.
    // With bLowLatencyMode == 0 it is a 0 ms pass-through (no added stall),
    // but without it libxess_fg.dll refuses to interpolate (framesPresented == 1).
    const auto r_sleep = h->ll_sleep_fn(h->ll, id);
    h->ll_marker_fn(h->ll, id, XELL_SIMULATION_START);
    h->ll_marker_fn(h->ll, id, XELL_SIMULATION_END);
    h->ll_marker_fn(h->ll, id, XELL_RENDERSUBMIT_START);
    const auto r_en = h->set_enabled_fn(h->fg, 1);

    if (FAILED(h->alloc->Reset()) || FAILED(h->cmd->Reset(h->alloc.Get(), nullptr))) return 0;
    auto* cmd = h->cmd.Get();

    const UINT bb_idx = h->swapchain->GetCurrentBackBufferIndex();
    ComPtr<ID3D12Resource> bb;
    if (FAILED(h->swapchain->GetBuffer(bb_idx, IID_PPV_ARGS(&bb)))) return 0;

    transition(cmd, h->shared_color_in.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_SOURCE);
    transition(cmd, bb.Get(), D3D12_RESOURCE_STATE_PRESENT, D3D12_RESOURCE_STATE_COPY_DEST);
    cmd->CopyResource(bb.Get(), h->shared_color_in.Get());
    transition(cmd, h->shared_color_in.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE, D3D12_RESOURCE_STATE_COMMON);
    transition(cmd, bb.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_PRESENT);

    // Zero-motion default (matches Veyra): h->motion_work is zero-initialized on the default heap
    // and remains permanently in D3D12_RESOURCE_STATE_COMMON, saving a full-res MV copy + 4 barriers.
    auto tag_tex = [&](xefg_swapchain_resource_type_t type, ID3D12Resource* tex) -> int {
        xefg_swapchain_d3d12_resource_data_t data{};
        data.type = type;
        data.validity = XEFG_SWAPCHAIN_RV_UNTIL_NEXT_PRESENT;
        data.pResource = tex;
        data.incomingState = D3D12_RESOURCE_STATE_COMMON;
        const auto d = tex->GetDesc();
        data.resourceSize = {uint32_t(d.Width), d.Height};
        return int(h->tag_res_fn(h->fg, nullptr, id, &data));
    };
    const int r_mv = tag_tex(XEFG_SWAPCHAIN_RES_MOTION_VECTOR, h->motion_work.Get());
    const int r_dp = tag_tex(XEFG_SWAPCHAIN_RES_DEPTH, h->depth_const.Get());

    xefg_swapchain_frame_constant_data_t fc{};
    for (unsigned i = 0; i < 4; ++i) {
        fc.viewMatrix[i * 5] = 1.0f;
        fc.projectionMatrix[i * 5] = 1.0f;
    }
    fc.motionVectorScaleX = 1.0f;
    fc.motionVectorScaleY = 1.0f;
    fc.resetHistory = (id == 1) ? 1 : 0;
    // Break the self-locking frameRenderTime feedback loop (README-MFG-Pacing.md §3.6):
    // subtract burst-pacing blocking time from the measured period so the provider sizes
    // generated-frame intervals from true render time rather than paced period.
    const double paced_render_ms = xess_pacing_render_time_ms();
    const float fed_ms = (paced_render_ms > 0.5 && std::isfinite(paced_render_ms))
        ? static_cast<float>(paced_render_ms)
        : ((std::isfinite(elapsed_ms) && elapsed_ms > 0.5f) ? elapsed_ms : 16.6667f);
    fc.frameRenderTime = fed_ms;
    xess_pacing_note_fed_frame_time(static_cast<double>(fed_ms));
    const int r_fc = int(h->tag_const_fn(h->fg, id, &fc));

    if (FAILED(cmd->Close())) return 0;
    ID3D12CommandList* lists[] = {cmd};
    h->queue->ExecuteCommandLists(1, lists);
    // Signal after the copy (no pre-Present CPU stall!). Present runs on the same queue, and by the
    // time Present returns the ~0.1 ms copy has already completed; we check the fence after Present
    // so shared_color_in and alloc are guaranteed idle before the next frame without adding any bubble.
    const uint64_t copy_fence_val = ++h->fence_val;
    const bool signaled = SUCCEEDED(h->queue->Signal(h->fence.Get(), copy_fence_val));
    h->ll_marker_fn(h->ll, id, XELL_RENDERSUBMIT_END);

    const int r_pid = int(h->set_present_id_fn(h->fg, id));
    h->ll_marker_fn(h->ll, id, XELL_PRESENT_START);
    const UINT sync = use_vsync ? 1 : 0;
    const UINT flags = (!use_vsync && h->allow_tearing) ? DXGI_PRESENT_ALLOW_TEARING : 0;
    const HRESULT hr_p = h->swapchain->Present(sync, flags);
    h->ll_marker_fn(h->ll, id, XELL_PRESENT_END);

    if (signaled && h->fence->GetCompletedValue() < copy_fence_val) {
        if (SUCCEEDED(h->fence->SetEventOnCompletion(copy_fence_val, h->fence_evt))) {
            WaitForSingleObject(h->fence_evt, 2000);
        }
    }

    xefg_swapchain_present_status_t st{};
    if (h->get_status_fn(h->fg, &st) >= 0) {
        if (id == 1 || id == 5 || st.frameGenResult < 0) {
            std::fprintf(stderr,
                "[MDT-FG] XeSS-FG status: id=%u enabled=%u result=%d presented=%u active=%u | sleep=%d en=%d mv=%d dp=%d fc=%d pid=%d hr=0x%X sync=%u flags=0x%X\n",
                id, unsigned(st.isFrameGenEnabled), int(st.frameGenResult),
                unsigned(st.framesPresented), unsigned(h->active_interp),
                int(r_sleep), int(r_en), r_mv, r_dp, r_fc, r_pid, unsigned(hr_p), unsigned(sync), unsigned(flags));
        }
        if (st.framesPresented > 0) {
            return int32_t(st.framesPresented);
        }
    }
    return int32_t(h->active_interp + 1);
}

void mdt_xess_fg_destroy(void* handle_ptr) {
    if (!handle_ptr) return;
    auto* h = static_cast<XessFgHandle*>(handle_ptr);
    h->wait_gpu();
    h->swapchain.Reset();
    if (h->fg && h->destroy_fg_fn) h->destroy_fg_fn(h->fg);
    if (h->ll && h->ll_destroy_fn) h->ll_destroy_fn(h->ll);
    xess_pacing_release();
    xess_mfg_unlock_release();
    if (h->fence_evt) CloseHandle(h->fence_evt);
    if (h->fg_dll) FreeLibrary(h->fg_dll);
    if (h->ll_dll) FreeLibrary(h->ll_dll);
    delete h;
}

} // extern "C"
