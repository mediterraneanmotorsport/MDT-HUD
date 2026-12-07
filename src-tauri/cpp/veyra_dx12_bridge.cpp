// Native DirectX 12 Interop Bridge for AMD FidelityFX FSR 4.0 ML / FSR 3.1 (FG + SR)
// Zero-copy VRAM sharing with MDT-FG's DX11 worker via NT shared handles (`OpenSharedHandle`).
// Modeled directly on Veyra-NRVideo's FsrFgPresenter.cpp & FsrSrBackend.cpp.

#include <windows.h>
#include <d3d12.h>
#include <dxgi1_6.h>
#include <wrl/client.h>

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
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
    if (h->set_ll_fn(h->fg, h->ll) < 0) {
        return cleanup_fail("xefgSwapChainSetLatencyReduction falló");
    }
    // XeLL low-latency mode is OFF on purpose: xellSleep() delays the caller to shorten the render
    // queue, which helps a game loop but not us: our frames arrive when the game presents, so any
    // sleep only postpones an already finished frame and breaks the cadence (stutter, 2026-12-06).
    (void)low_latency;
    xell_sleep_params_t sleep{};
    sleep.bLowLatencyMode = 0;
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
    h->set_num_interp_fn(h->fg, h->active_interp);
    if (h->get_sc_ptr_fn(h->fg, __uuidof(IDXGISwapChain3), reinterpret_cast<void**>(h->swapchain.GetAddressOf())) < 0 || !h->swapchain) {
        return cleanup_fail("xefgSwapChainD3D12GetSwapChainPtr falló");
    }
    h->set_enabled_fn(h->fg, 1);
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
    // No xellSleep (see create): the markers alone keep XeLL/XeSS-FG frame timing informed.
    h->ll_marker_fn(h->ll, id, XELL_SIMULATION_START);
    h->ll_marker_fn(h->ll, id, XELL_SIMULATION_END);
    h->ll_marker_fn(h->ll, id, XELL_RENDERSUBMIT_START);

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

    transition(cmd, h->shared_motion_in.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_SOURCE);
    transition(cmd, h->motion_work.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_COPY_DEST);
    cmd->CopyResource(h->motion_work.Get(), h->shared_motion_in.Get());
    transition(cmd, h->shared_motion_in.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE, D3D12_RESOURCE_STATE_COMMON);
    transition(cmd, h->motion_work.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_COMMON);

    auto tag_tex = [&](xefg_swapchain_resource_type_t type, ID3D12Resource* tex) {
        xefg_swapchain_d3d12_resource_data_t data{};
        data.type = type;
        data.validity = XEFG_SWAPCHAIN_RV_UNTIL_NEXT_PRESENT;
        data.pResource = tex;
        data.incomingState = D3D12_RESOURCE_STATE_COMMON;
        const auto d = tex->GetDesc();
        data.resourceSize = {uint32_t(d.Width), d.Height};
        h->tag_res_fn(h->fg, nullptr, id, &data);
    };
    tag_tex(XEFG_SWAPCHAIN_RES_MOTION_VECTOR, h->motion_work.Get());
    tag_tex(XEFG_SWAPCHAIN_RES_DEPTH, h->depth_const.Get());

    xefg_swapchain_frame_constant_data_t fc{};
    for (unsigned i = 0; i < 4; ++i) {
        fc.viewMatrix[i * 5] = 1.0f;
        fc.projectionMatrix[i * 5] = 1.0f;
    }
    fc.motionVectorScaleX = 1.0f;
    fc.motionVectorScaleY = 1.0f;
    fc.resetHistory = (id == 1) ? 1 : 0;
    fc.frameRenderTime = (std::isfinite(elapsed_ms) && elapsed_ms > 0.5f) ? elapsed_ms : 16.6667f;
    h->tag_const_fn(h->fg, id, &fc);

    if (FAILED(cmd->Close())) return 0;
    ID3D12CommandList* lists[] = {cmd};
    h->queue->ExecuteCommandLists(1, lists);
    // Wait only for the copies (~0.1 ms): DX11 may overwrite the shared inputs for the next frame
    // and the allocator is reset next call. Waiting AFTER Present (as before) also waited for the
    // XeSS-FG interpolation, blocking this thread past the next real frame (stutter, 2026-12-06).
    h->wait_gpu();
    h->ll_marker_fn(h->ll, id, XELL_RENDERSUBMIT_END);

    h->ll_marker_fn(h->ll, id, XELL_PRESENT_START);
    h->set_present_id_fn(h->fg, id);
    const UINT sync = use_vsync ? 1 : 0;
    const UINT flags = (!use_vsync && h->allow_tearing) ? DXGI_PRESENT_ALLOW_TEARING : 0;
    h->swapchain->Present(sync, flags);
    h->ll_marker_fn(h->ll, id, XELL_PRESENT_END);

    xefg_swapchain_present_status_t st{};
    if (h->get_status_fn(h->fg, &st) >= 0 && st.framesPresented > 0) {
        return int32_t(st.framesPresented);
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
    if (h->fence_evt) CloseHandle(h->fence_evt);
    if (h->fg_dll) FreeLibrary(h->fg_dll);
    if (h->ll_dll) FreeLibrary(h->ll_dll);
    delete h;
}

} // extern "C"
