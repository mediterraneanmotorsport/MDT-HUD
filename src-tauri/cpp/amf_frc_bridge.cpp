// Native DirectX 11 bridge for AMD AMF FRC (Fluid Motion Frames / Frame Rate Conversion)
// Loads System32\amfrt64.dll directly from the installed AMD Adrenalin driver (0 external DLLs, 0% EAC risk).
// Inspired by Veyra-NRVideo's AmfFrcBackend (MIT AMF SDK headers).

#include <windows.h>
#include <d3d11.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>

#include "core/Factory.h"
#include "core/Context.h"
#include "core/Surface.h"
#include "components/Component.h"
#include "components/FRC.h"
#include "components/HQScaler.h"

namespace {

struct AmfRuntime {
    amf::AMFFactory* factory = nullptr;
    uint64_t version = 0;
};

const AmfRuntime& get_amf_runtime() {
    static AmfRuntime rt;
    static std::once_flag once;
    std::call_once(once, []() {
        // Pre-bind system d3dcompiler_47.dll so AMF shader reflection never loads an older copy
        if (!GetModuleHandleW(L"d3dcompiler_47.dll")) {
            LoadLibraryExW(L"d3dcompiler_47.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
        }
        HMODULE mod = LoadLibraryExW(AMF_DLL_NAME, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (!mod) return;
        auto query_fn = reinterpret_cast<AMFQueryVersion_Fn>(GetProcAddress(mod, AMF_QUERY_VERSION_FUNCTION_NAME));
        auto init_fn  = reinterpret_cast<AMFInit_Fn>(GetProcAddress(mod, AMF_INIT_FUNCTION_NAME));
        if (!init_fn) return;
        amf_uint64 installed = 0;
        if (query_fn) query_fn(&installed);
        rt.version = installed;
        const amf_uint64 requested = (installed && installed < AMF_FULL_VERSION) ? installed : AMF_FULL_VERSION;
        if (init_fn(requested, &rt.factory) != AMF_OK) {
            rt.factory = nullptr;
        }
    });
    return rt;
}

void write_err(char* buf, uint32_t cap, const char* msg) {
    if (!buf || cap == 0) return;
    std::snprintf(buf, cap, "%s", msg ? msg : "");
}

struct AmfFrcHandle {
    static constexpr int kRing = 4;
    amf::AMFContextPtr context;
    amf::AMFComponentPtr frc;
    ID3D11Texture2D* inputs[kRing] = {};
    amf::AMFSurfacePtr held_out;
    int next_slot = 0;
    uint32_t width = 0;
    uint32_t height = 0;
    uint64_t frame_count = 0;
};

} // namespace

extern "C" {

int32_t mdt_amf_frc_is_available() {
    wchar_t sysdir[MAX_PATH] = {};
    if (!GetSystemDirectoryW(sysdir, MAX_PATH)) return 0;
    wchar_t full[MAX_PATH] = {};
    std::swprintf(full, MAX_PATH, L"%ls\\amfrt64.dll", sysdir);
    DWORD attr = GetFileAttributesW(full);
    return (attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY)) ? 1 : 0;
}

void* mdt_amf_frc_create(
    void* d3d11_device_ptr,
    uint32_t width,
    uint32_t height,
    int32_t profile,      // 0 = LOW, 1 = HIGH, 2 = SUPER
    int32_t perf_search,  // 0 = NATIVE, 1 = PERFORMANCE
    char* err_buf,
    uint32_t err_cap
) {
    if (!d3d11_device_ptr || width < 64 || height < 64) {
        write_err(err_buf, err_cap, "Parámetros DX11 inválidos para AMF FRC");
        return nullptr;
    }
    const auto& rt = get_amf_runtime();
    if (!rt.factory) {
        write_err(err_buf, err_cap, "amfrt64.dll no disponible (se requiere GPU/driver AMD)");
        return nullptr;
    }

    auto* h = new AmfFrcHandle();
    h->width = width;
    h->height = height;

    AMF_RESULT res = rt.factory->CreateContext(&h->context);
    if (res != AMF_OK || !h->context) {
        char tmp[128];
        std::snprintf(tmp, sizeof(tmp), "AMF CreateContext falló (code=%d)", int(res));
        write_err(err_buf, err_cap, tmp);
        delete h;
        return nullptr;
    }

    res = h->context->InitDX11(d3d11_device_ptr, amf::AMF_DX11_0);
    if (res != AMF_OK) {
        char tmp[128];
        std::snprintf(tmp, sizeof(tmp), "AMF InitDX11 falló (code=%d)", int(res));
        write_err(err_buf, err_cap, tmp);
        h->context->Terminate();
        delete h;
        return nullptr;
    }

    res = rt.factory->CreateComponent(h->context, AMFFRC, &h->frc);
    if (res != AMF_OK || !h->frc) {
        char tmp[128];
        std::snprintf(tmp, sizeof(tmp), "AMF CreateComponent(AMFFRC) falló (code=%d)", int(res));
        write_err(err_buf, err_cap, tmp);
        h->context->Terminate();
        delete h;
        return nullptr;
    }

    int64_t prof_val = (profile <= 0) ? FRC_PROFILE_LOW : (profile == 1 ? FRC_PROFILE_HIGH : FRC_PROFILE_SUPER);
    int64_t mv_val   = perf_search ? FRC_MV_SEARCH_PERFORMANCE : FRC_MV_SEARCH_NATIVE;

    h->frc->SetProperty(AMF_FRC_ENGINE_TYPE, amf_int64(FRC_ENGINE_DX11));
    h->frc->SetProperty(AMF_FRC_MODE, amf_int64(FRC_ONLY_INTERPOLATED));
    h->frc->SetProperty(AMF_FRC_ENABLE_FALLBACK, true);
    h->frc->SetProperty(AMF_FRC_INDICATOR, false);
    h->frc->SetProperty(AMF_FRC_PROFILE, amf_int64(prof_val));
    h->frc->SetProperty(AMF_FRC_MV_SEARCH_MODE, amf_int64(mv_val));
    h->frc->SetProperty(AMF_FRC_USE_FUTURE_FRAME, false);

    res = h->frc->Init(amf::AMF_SURFACE_BGRA, amf_int32(width), amf_int32(height));
    if (res != AMF_OK) {
        char tmp[160];
        std::snprintf(tmp, sizeof(tmp), "AMF FRC Init DX11 falló (code=%d, %ux%u)", int(res), width, height);
        write_err(err_buf, err_cap, tmp);
        h->frc->Terminate();
        h->context->Terminate();
        delete h;
        return nullptr;
    }

    auto* dev = static_cast<ID3D11Device*>(d3d11_device_ptr);
    D3D11_TEXTURE2D_DESC desc = {};
    desc.Width = width;
    desc.Height = height;
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.SampleDesc.Count = 1;
    desc.Usage = D3D11_USAGE_DEFAULT;
    desc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;

    for (int i = 0; i < AmfFrcHandle::kRing; ++i) {
        if (FAILED(dev->CreateTexture2D(&desc, nullptr, &h->inputs[i])) || !h->inputs[i]) {
            write_err(err_buf, err_cap, "No se pudieron crear las texturas ring DX11 para AMF FRC");
            for (int j = 0; j < i; ++j) {
                if (h->inputs[j]) h->inputs[j]->Release();
            }
            h->frc->Terminate();
            h->context->Terminate();
            delete h;
            return nullptr;
        }
    }

    return static_cast<void*>(h);
}

// Copies src_tex into the AMF input ring, runs hardware AMF FRC on GPU, and copies the
// interpolated midpoint frame (t=0.5) directly into dst_tex (zero CPU readback!).
// Returns: 1 = interpolated frame copied to dst_tex, 0 = warming up / no output yet, -1 = error.
int32_t mdt_amf_frc_submit_and_copy(
    void* handle_ptr,
    void* d3d11_ctx_ptr,
    void* src_tex_ptr,
    void* dst_tex_ptr,
    int64_t pts_100ns
) {
    if (!handle_ptr || !d3d11_ctx_ptr || !src_tex_ptr || !dst_tex_ptr) return -1;
    auto* h = static_cast<AmfFrcHandle*>(handle_ptr);
    auto* ctx = static_cast<ID3D11DeviceContext*>(d3d11_ctx_ptr);
    auto* src = static_cast<ID3D11Texture2D*>(src_tex_ptr);
    auto* dst = static_cast<ID3D11Texture2D*>(dst_tex_ptr);

    const int slot = h->next_slot;
    h->next_slot = (h->next_slot + 1) % AmfFrcHandle::kRing;
    ctx->CopyResource(h->inputs[slot], src);

    amf::AMFSurfacePtr surface;
    AMF_RESULT res = h->context->CreateSurfaceFromDX11Native(h->inputs[slot], &surface, nullptr);
    if (res != AMF_OK || !surface) return -1;
    surface->SetPts(pts_100ns);

    res = h->frc->SubmitInput(surface);
    for (int retry = 0; res == AMF_INPUT_FULL && retry < 4; ++retry) {
        amf::AMFDataPtr stale;
        h->frc->QueryOutput(&stale);
        res = h->frc->SubmitInput(surface);
    }
    if (res != AMF_OK && res != AMF_NEED_MORE_INPUT) return -1;

    ++h->frame_count;
    amf::AMFSurfacePtr latest_out;
    for (int i = 0; i < 4; ++i) {
        amf::AMFDataPtr data;
        res = h->frc->QueryOutput(&data);
        if (!data) break;
        latest_out = amf::AMFSurfacePtr(data);
    }

    // First 2 frames are warm-up (per Veyra AMD_AMF_FRC doc: frame 0 has no pair, frame 1 repeats)
    if (!latest_out || h->frame_count <= 2) {
        return 0;
    }
    amf::AMFPlane* plane = latest_out->GetPlaneAt(0);
    if (!plane || !plane->GetNative()) return 0;

    auto* out_tex = static_cast<ID3D11Texture2D*>(plane->GetNative());
    ctx->CopyResource(dst, out_tex);
    h->held_out = latest_out; // keep surface alive until next frame
    return 1;
}

void mdt_amf_frc_destroy(void* handle_ptr) {
    if (!handle_ptr) return;
    auto* h = static_cast<AmfFrcHandle*>(handle_ptr);
    h->held_out = nullptr;
    if (h->frc) {
        h->frc->Terminate();
        h->frc = nullptr;
    }
    for (int i = 0; i < AmfFrcHandle::kRing; ++i) {
        if (h->inputs[i]) {
            h->inputs[i]->Release();
            h->inputs[i] = nullptr;
        }
    }
    if (h->context) {
        h->context->Terminate();
        h->context = nullptr;
    }
    delete h;
}

// ============================================================================
// AMD AMF HQScaler (VideoSR 1.1 / FSR 1.0 Super Resolution) — Native DX11 GPU
// ============================================================================
struct AmfSrHandle {
    amf::AMFContextPtr context;
    amf::AMFComponentPtr scaler;
    ID3D11Texture2D* input = nullptr;
    amf::AMFSurfacePtr held_out;
    uint32_t width = 0;
    uint32_t height = 0;
    int32_t algo = 2;
    float last_sharpness = -1.0f;
};

void* mdt_amf_sr_create(
    void* d3d11_device_ptr,
    uint32_t width,
    uint32_t height,
    int32_t algo,       // 1 = VideoSR 1.0 / FSR 1.0, 2 = VideoSR 1.1
    float sharpness,    // 0.0 .. 2.0
    char* err_buf,
    uint32_t err_cap
) {
    if (!d3d11_device_ptr || width < 64 || height < 64) {
        write_err(err_buf, err_cap, "Parámetros DX11 inválidos para AMF VideoSR");
        return nullptr;
    }
    const auto& rt = get_amf_runtime();
    if (!rt.factory) {
        write_err(err_buf, err_cap, "amfrt64.dll no disponible (se requiere GPU/driver AMD)");
        return nullptr;
    }

    auto* h = new AmfSrHandle();
    h->width = width;
    h->height = height;
    h->algo = algo;

    AMF_RESULT res = rt.factory->CreateContext(&h->context);
    if (res != AMF_OK || !h->context) {
        write_err(err_buf, err_cap, "AMF VideoSR CreateContext falló");
        delete h;
        return nullptr;
    }
    res = h->context->InitDX11(d3d11_device_ptr, amf::AMF_DX11_0);
    if (res != AMF_OK) {
        write_err(err_buf, err_cap, "AMF VideoSR InitDX11 falló");
        h->context->Terminate();
        delete h;
        return nullptr;
    }
    res = rt.factory->CreateComponent(h->context, AMFHQScaler, &h->scaler);
    if (res != AMF_OK || !h->scaler) {
        write_err(err_buf, err_cap, "AMF CreateComponent(AMFHQScaler) falló");
        h->context->Terminate();
        delete h;
        return nullptr;
    }

    const amf_int64 alg_val = (algo == 1)
        ? amf_int64(AMF_HQ_SCALER_ALGORITHM_VIDEOSR1_0)
        : amf_int64(AMF_HQ_SCALER_ALGORITHM_VIDEOSR1_1);
    const float sh = (sharpness < 0.0f) ? 0.0f : (sharpness > 2.0f ? 2.0f : sharpness);

    h->scaler->SetProperty(AMF_HQ_SCALER_ENGINE_TYPE, amf_int64(amf::AMF_MEMORY_DX11));
    h->scaler->SetProperty(AMF_HQ_SCALER_ALGORITHM, alg_val);
    h->scaler->SetProperty(AMF_HQ_SCALER_OUTPUT_SIZE, AMFConstructSize(amf_int32(width), amf_int32(height)));
    h->scaler->SetProperty(AMF_HQ_SCALER_KEEP_ASPECT_RATIO, false);
    h->scaler->SetProperty(AMF_HQ_SCALER_FROM_SRGB, false);
    h->scaler->SetProperty(AMF_HQ_SCALER_SHARPNESS, sh);
    h->last_sharpness = sh;

    res = h->scaler->Init(amf::AMF_SURFACE_BGRA, amf_int32(width), amf_int32(height));
    if (res != AMF_OK) {
        char tmp[160];
        std::snprintf(tmp, sizeof(tmp), "AMF HQScaler Init falló (code=%d, algo=%d)", int(res), algo);
        write_err(err_buf, err_cap, tmp);
        h->scaler->Terminate();
        h->context->Terminate();
        delete h;
        return nullptr;
    }

    auto* dev = static_cast<ID3D11Device*>(d3d11_device_ptr);
    D3D11_TEXTURE2D_DESC desc = {};
    desc.Width = width;
    desc.Height = height;
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.SampleDesc.Count = 1;
    desc.Usage = D3D11_USAGE_DEFAULT;
    desc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    if (FAILED(dev->CreateTexture2D(&desc, nullptr, &h->input)) || !h->input) {
        write_err(err_buf, err_cap, "No se pudo crear textura DX11 para AMF VideoSR");
        h->scaler->Terminate();
        h->context->Terminate();
        delete h;
        return nullptr;
    }
    return static_cast<void*>(h);
}

int32_t mdt_amf_sr_apply(
    void* handle_ptr,
    void* d3d11_ctx_ptr,
    void* src_tex_ptr,
    void* dst_tex_ptr,
    float sharpness
) {
    if (!handle_ptr || !d3d11_ctx_ptr || !src_tex_ptr || !dst_tex_ptr) return -1;
    auto* h = static_cast<AmfSrHandle*>(handle_ptr);
    auto* ctx = static_cast<ID3D11DeviceContext*>(d3d11_ctx_ptr);
    auto* src = static_cast<ID3D11Texture2D*>(src_tex_ptr);
    auto* dst = static_cast<ID3D11Texture2D*>(dst_tex_ptr);

    const float sh = (sharpness < 0.0f) ? 0.0f : (sharpness > 2.0f ? 2.0f : sharpness);
    if (sh != h->last_sharpness) {
        h->scaler->SetProperty(AMF_HQ_SCALER_SHARPNESS, sh);
        h->last_sharpness = sh;
    }

    ctx->CopyResource(h->input, src);
    amf::AMFSurfacePtr surface;
    AMF_RESULT res = h->context->CreateSurfaceFromDX11Native(h->input, &surface, nullptr);
    if (res != AMF_OK || !surface) return -1;

    res = h->scaler->SubmitInput(surface);
    if (res != AMF_OK && res != AMF_NEED_MORE_INPUT) return -1;

    amf::AMFDataPtr data;
    res = h->scaler->QueryOutput(&data);
    if (res != AMF_OK || !data) return 0;

    amf::AMFSurfacePtr out_surf(data);
    if (!out_surf || !out_surf->GetPlaneAt(0) || !out_surf->GetPlaneAt(0)->GetNative()) return 0;

    auto* out_tex = static_cast<ID3D11Texture2D*>(out_surf->GetPlaneAt(0)->GetNative());
    ctx->CopyResource(dst, out_tex);
    h->held_out = out_surf;
    return 1;
}

void mdt_amf_sr_destroy(void* handle_ptr) {
    if (!handle_ptr) return;
    auto* h = static_cast<AmfSrHandle*>(handle_ptr);
    h->held_out = nullptr;
    if (h->scaler) {
        h->scaler->Terminate();
        h->scaler = nullptr;
    }
    if (h->input) {
        h->input->Release();
        h->input = nullptr;
    }
    if (h->context) {
        h->context->Terminate();
        h->context = nullptr;
    }
    delete h;
}

} // extern "C"
