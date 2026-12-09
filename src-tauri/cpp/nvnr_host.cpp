// MDT-HUD · DLSS 5 Neural Rendering on NVIDIA RTX (nvngx.dll_mdtnr.dll)
//
// Runs the user's own `nvngx_dlssnr.dll` (NVIDIA's NR snippet, NGX feature 18) on the frame MDT-FX is
// about to present. Nothing touches Le Mans Ultimate: the frame is the one MDT-FX captured and processed.
//
// Why this is a separate DLL with this file name: the NR snippet looks at the module that calls its
// exports and only answers callers whose path contains "nvngx.dll" (the same reason OptiScaler's
// forwarder is called "nvngx.dll_dlssnr.dll"). So the calls have to come from a module with that name;
// no import table or memory of NVIDIA's DLL is patched.
//
// Per frame, all on the GPU (no CPU wait in the normal case):
//   D3D11: copy the back buffer into a shared BGRA texture, signal a shared fence
//   D3D12: wait, downscale into the 8-bit RGBA proxy Feature 18 consumes, EvaluateFeature, then
//          out = full-res source + (NR(proxy) - proxy) upsampled  (identical to NR output at scale 1)
//          signal the fence
//   D3D11: wait, copy the shared output back into the back buffer
//
// The NGX ABI below (parameter block vtable order, export signatures, Feature 18 parameter names) is
// written from public facts: NVIDIA's DLSS SDK headers and the MIT-licensed DLSSNR-AMD project
// (windows/src/pe/nr_ngx_abi.hpp), which documents MSVC's slot order for NVSDK_NGX_Parameter.
// No code from GPL projects is used.
//
// Licence: MIT (same as MDT-HUD).

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11_4.h>
#include <d3d12.h>
#include <d3dcompiler.h>
#include <dxgi1_4.h>
#include <wrl/client.h>

#include <algorithm>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <mutex>
#include <string>

using Microsoft::WRL::ComPtr;

// ---------------------------------------------------------------------------------------------
// NGX ABI (the slice we need)
// ---------------------------------------------------------------------------------------------
namespace ngx {

enum Result : int {
    Success = 0x1,
    Fail = (int)0xBAD00000,
};
inline bool ok(int r) { return (r & 0xFFF00000) != (int)0xBAD00000; }

constexpr int kFeatureNeuralRendering = 18;
constexpr int kVersionApi = 0x15;
// Application id the NR snippet accepts in NVSDK_NGX_D3D12_Init_Ext.
constexpr unsigned long long kSnippetAppId = 0x0876232Cull;

struct Handle { unsigned int Id; };
struct Parameter;

// MSVC lays out NVSDK_NGX_Parameter's overloaded virtuals in reverse declaration order per name,
// so the table is written out by hand in the order NVIDIA's (MSVC-built) snippet calls it.
struct ParameterVtbl {
    void (*SetVoidPtr)(Parameter*, const char*, void*);
    void (*SetD3D12Resource)(Parameter*, const char*, ID3D12Resource*);
    void (*SetD3D11Resource)(Parameter*, const char*, ID3D11Resource*);
    void (*SetInt)(Parameter*, const char*, int);
    void (*SetUInt)(Parameter*, const char*, unsigned int);
    void (*SetDouble)(Parameter*, const char*, double);
    void (*SetFloat)(Parameter*, const char*, float);
    void (*SetULL)(Parameter*, const char*, unsigned long long);
    int (*GetVoidPtr)(const Parameter*, const char*, void**);
    int (*GetD3D12Resource)(const Parameter*, const char*, ID3D12Resource**);
    int (*GetD3D11Resource)(const Parameter*, const char*, ID3D11Resource**);
    int (*GetInt)(const Parameter*, const char*, int*);
    int (*GetUInt)(const Parameter*, const char*, unsigned int*);
    int (*GetDouble)(const Parameter*, const char*, double*);
    int (*GetFloat)(const Parameter*, const char*, float*);
    int (*GetULL)(const Parameter*, const char*, unsigned long long*);
    void (*Reset)(Parameter*);
};
static_assert(sizeof(ParameterVtbl) == 17 * sizeof(void*), "17 slots");

struct Parameter {
    const ParameterVtbl* vtbl;
};

using InitExtFn = int(__cdecl*)(unsigned long long, const wchar_t*, ID3D12Device*, int, const Parameter*);
using CreateFeatureFn = int(__cdecl*)(ID3D12GraphicsCommandList*, int, Parameter*, Handle**);
using EvaluateFeatureFn = int(__cdecl*)(ID3D12GraphicsCommandList*, const Handle*, const Parameter*, void*);
using ReleaseFeatureFn = int(__cdecl*)(Handle*);
using ShutdownFn = int(__cdecl*)(ID3D12Device*);

// Our own parameter block: a name -> typed value map behind the vtable above.
struct Block {
    Parameter base;  // must be first: the snippet only ever sees &base
    enum Kind { Ptr, Res12, Res11, I32, U32, F64, F32, U64 };
    struct Value {
        Kind kind;
        union { void* p; long long i; unsigned long long u; double d; };
    };
    std::map<std::string, Value> values;
    mutable std::mutex mu;

    static Block* of(const Parameter* p) { return reinterpret_cast<Block*>(const_cast<Parameter*>(p)); }
    void put(const char* n, Value v) {
        if (!n) return;
        std::lock_guard<std::mutex> g(mu);
        values[n] = v;
    }
    bool find(const char* n, Value& out) const {
        if (!n) return false;
        std::lock_guard<std::mutex> g(mu);
        auto it = values.find(n);
        if (it == values.end()) return false;
        out = it->second;
        return true;
    }
    static double num(const Value& v) {
        switch (v.kind) {
        case I32: return (double)v.i;
        case U32: case U64: return (double)v.u;
        case F32: case F64: return v.d;
        default: return 0.0;
        }
    }
    static bool isNum(const Value& v) { return v.kind == I32 || v.kind == U32 || v.kind == U64 || v.kind == F32 || v.kind == F64; }

    static void sPtr(Parameter* p, const char* n, void* v) { Value x{Ptr}; x.p = v; of(p)->put(n, x); }
    static void sR12(Parameter* p, const char* n, ID3D12Resource* v) { Value x{Res12}; x.p = v; of(p)->put(n, x); }
    static void sR11(Parameter* p, const char* n, ID3D11Resource* v) { Value x{Res11}; x.p = v; of(p)->put(n, x); }
    static void sI(Parameter* p, const char* n, int v) { Value x{I32}; x.i = v; of(p)->put(n, x); }
    static void sU(Parameter* p, const char* n, unsigned int v) { Value x{U32}; x.u = v; of(p)->put(n, x); }
    static void sD(Parameter* p, const char* n, double v) { Value x{F64}; x.d = v; of(p)->put(n, x); }
    static void sF(Parameter* p, const char* n, float v) { Value x{F32}; x.d = v; of(p)->put(n, x); }
    static void sULL(Parameter* p, const char* n, unsigned long long v) { Value x{U64}; x.u = v; of(p)->put(n, x); }

    static int gPtr(const Parameter* p, const char* n, void** o) {
        Value v; if (!o || !of(p)->find(n, v)) return Fail;
        if (v.kind == Ptr || v.kind == Res12 || v.kind == Res11) { *o = v.p; return Success; }
        return Fail;
    }
    static int gR12(const Parameter* p, const char* n, ID3D12Resource** o) {
        Value v; if (!o || !of(p)->find(n, v) || (v.kind != Res12 && v.kind != Ptr)) return Fail;
        *o = (ID3D12Resource*)v.p; return Success;
    }
    static int gR11(const Parameter* p, const char* n, ID3D11Resource** o) {
        Value v; if (!o || !of(p)->find(n, v) || (v.kind != Res11 && v.kind != Ptr)) return Fail;
        *o = (ID3D11Resource*)v.p; return Success;
    }
    static int gI(const Parameter* p, const char* n, int* o) {
        Value v; if (!o || !of(p)->find(n, v) || !isNum(v)) return Fail; *o = (int)num(v); return Success;
    }
    static int gU(const Parameter* p, const char* n, unsigned int* o) {
        Value v; if (!o || !of(p)->find(n, v) || !isNum(v)) return Fail; *o = (unsigned int)num(v); return Success;
    }
    static int gD(const Parameter* p, const char* n, double* o) {
        Value v; if (!o || !of(p)->find(n, v) || !isNum(v)) return Fail; *o = num(v); return Success;
    }
    static int gF(const Parameter* p, const char* n, float* o) {
        Value v; if (!o || !of(p)->find(n, v) || !isNum(v)) return Fail; *o = (float)num(v); return Success;
    }
    static int gULL(const Parameter* p, const char* n, unsigned long long* o) {
        Value v; if (!o || !of(p)->find(n, v)) return Fail;
        if (v.kind == Ptr || v.kind == Res12 || v.kind == Res11) { *o = (unsigned long long)v.p; return Success; }
        if (!isNum(v)) return Fail;
        *o = (unsigned long long)num(v); return Success;
    }
    static void reset(Parameter* p) { std::lock_guard<std::mutex> g(of(p)->mu); of(p)->values.clear(); }

    static const ParameterVtbl* table() {
        static const ParameterVtbl t = {sPtr, sR12, sR11, sI, sU, sD, sF, sULL,
                                        gPtr, gR12, gR11, gI, gU, gD, gF, gULL, reset};
        return &t;
    }
    Block() { base.vtbl = table(); }
};

// Writes a float through whatever parameter object NGX hands the callback (ours or the snippet's own).
inline void setFloat(Parameter* p, const char* n, float v) { if (p && p->vtbl) p->vtbl->SetFloat(p, n, v); }

}  // namespace ngx

// ---------------------------------------------------------------------------------------------
// Log + last error
// ---------------------------------------------------------------------------------------------
// Test mode (MDTNR_PASSTHROUGH): 1 = network replaced by a copy (output == input), 2 = network output left
// at zero (output = input - proxy). Lets the D3D11/D3D12 plumbing be checked on any GPU, without NVIDIA's DLL.
static int passthrough() {
    char v[8] = {};
    return GetEnvironmentVariableA("MDTNR_PASSTHROUGH", v, sizeof(v)) ? atoi(v) : 0;
}

static std::mutex g_logMu;
static std::wstring g_logPath;
static char g_lastError[512] = "";

static void logf(const char* fmt, ...) {
    char buf[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    std::lock_guard<std::mutex> g(g_logMu);
    if (g_logPath.empty()) return;
    FILE* f = nullptr;
    if (_wfopen_s(&f, g_logPath.c_str(), L"a") == 0 && f) {
        SYSTEMTIME st;
        GetLocalTime(&st);
        fprintf(f, "%02d:%02d:%02d.%03d %s\n", st.wHour, st.wMinute, st.wSecond, st.wMilliseconds, buf);
        fclose(f);
    }
}

static void fail(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    {
        std::lock_guard<std::mutex> g(g_logMu);
        strncpy_s(g_lastError, buf, _TRUNCATE);
    }
    logf("ERROR %s", buf);
}

// ---------------------------------------------------------------------------------------------
// SEH boundaries around every call into NVIDIA's DLL (no C++ objects with destructors in here)
// ---------------------------------------------------------------------------------------------
static __declspec(noinline) int sehInit(ngx::InitExtFn fn, const wchar_t* dir, ID3D12Device* dev, DWORD& code) {
    code = 0;
    __try { return fn(ngx::kSnippetAppId, dir, dev, ngx::kVersionApi, nullptr); }
    __except (EXCEPTION_EXECUTE_HANDLER) { code = GetExceptionCode(); return ngx::Fail; }
}
static __declspec(noinline) int sehCreate(ngx::CreateFeatureFn fn, ID3D12GraphicsCommandList* l, ngx::Parameter* p,
                                         ngx::Handle** h, DWORD& code) {
    code = 0;
    __try { return fn(l, ngx::kFeatureNeuralRendering, p, h); }
    __except (EXCEPTION_EXECUTE_HANDLER) { code = GetExceptionCode(); return ngx::Fail; }
}
static __declspec(noinline) int sehEval(ngx::EvaluateFeatureFn fn, ID3D12GraphicsCommandList* l, const ngx::Handle* h,
                                       const ngx::Parameter* p, DWORD& code) {
    code = 0;
    __try { return fn(l, h, p, nullptr); }
    __except (EXCEPTION_EXECUTE_HANDLER) { code = GetExceptionCode(); return ngx::Fail; }
}
static __declspec(noinline) int sehRelease(ngx::ReleaseFeatureFn fn, ngx::Handle* h, DWORD& code) {
    code = 0;
    __try { return fn(h); }
    __except (EXCEPTION_EXECUTE_HANDLER) { code = GetExceptionCode(); return ngx::Fail; }
}
static __declspec(noinline) int sehShutdown(ngx::ShutdownFn fn, ID3D12Device* d, DWORD& code) {
    code = 0;
    __try { return fn(d); }
    __except (EXCEPTION_EXECUTE_HANDLER) { code = GetExceptionCode(); return ngx::Fail; }
}

static int __cdecl scalingRatioCallback(ngx::Parameter* p) {
    ngx::setFloat(p, "DLSSNR.ScalingRatio", 1.0f);
    return ngx::Success;
}

// ---------------------------------------------------------------------------------------------
// Shaders: fullscreen triangle, downscale into the proxy, residual upsample into the output
// ---------------------------------------------------------------------------------------------
static const char* kHlsl = R"(
Texture2D<float4> tSrc : register(t0);
Texture2D<float4> tNeural : register(t1);
Texture2D<float4> tProxy : register(t2);
SamplerState sLin : register(s0);
struct V { float4 pos : SV_Position; float2 uv : TEXCOORD0; };
V VSMain(uint id : SV_VertexID) {
    V o; o.uv = float2((id << 1) & 2, id & 2);
    o.pos = float4(o.uv * float2(2, -2) + float2(-1, 1), 0, 1); return o;
}
float4 PSDown(V i) : SV_Target { return float4(tSrc.SampleLevel(sLin, i.uv, 0).rgb, 1); }
float4 PSUp(V i) : SV_Target {
    float3 src = tSrc.Load(int3(i.pos.xy, 0)).rgb;
    float3 d = tNeural.SampleLevel(sLin, i.uv, 0).rgb - tProxy.SampleLevel(sLin, i.uv, 0).rgb;
    return float4(saturate(src + d), 1);
}
)";

// ---------------------------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------------------------
struct MdtNrControls {
    int style;          // 0 standard, 1 natural, 2 cinematic
    float intensity;    // 0..2
    float localTone;    // 0..2
    float localStructure;
    int reset;          // 1 = drop history this frame
    int interval;       // run the network 1 frame in N (1 = every frame); the others reuse its last result
};

struct Slot {
    ComPtr<ID3D12CommandAllocator> alloc;
    UINT64 doneValue = 0;
};

struct Ctx {
    HMODULE snippet = nullptr;
    ngx::InitExtFn initExt = nullptr;
    ngx::CreateFeatureFn createFeature = nullptr;
    ngx::EvaluateFeatureFn evaluate = nullptr;
    ngx::ReleaseFeatureFn release = nullptr;
    ngx::ShutdownFn shutdown = nullptr;
    bool ngxInit = false;
    ngx::Handle* feature = nullptr;
    ngx::Block createParams, evalParams;

    ComPtr<ID3D11Device5> dev11;
    ComPtr<ID3D12Device> dev;
    ComPtr<ID3D12CommandQueue> queue;
    ComPtr<ID3D12GraphicsCommandList> list;
    Slot slots[3];
    unsigned slotIdx = 0;

    ComPtr<ID3D12Fence> fence;
    ComPtr<ID3D11Fence> fence11;
    UINT64 fenceValue = 0;
    HANDLE fenceEvent = nullptr;

    // shared with D3D11 (full resolution, back buffer format)
    ComPtr<ID3D12Resource> in12, out12;
    ComPtr<ID3D11Texture2D> in11, out11;
    // private (NR resolution)
    ComPtr<ID3D12Resource> proxy, neural, motion, depth;

    ComPtr<ID3D12RootSignature> rootSig;
    ComPtr<ID3D12PipelineState> psoDown, psoUp;
    ComPtr<ID3D12DescriptorHeap> srvHeap, rtvHeap;
    UINT srvInc = 0, rtvInc = 0;

    ComPtr<ID3D12QueryHeap> queries;
    ComPtr<ID3D12Resource> queryReadback;
    double tsFreq = 0;
    float gpuMs = 0;
    float nrMs = 0;

    UINT width = 0, height = 0, nrW = 0, nrH = 0;
    DXGI_FORMAT format = DXGI_FORMAT_B8G8R8A8_UNORM;
    int preset = 0;
    bool firstFrame = true;
    UINT64 frames = 0;
    UINT64 nrRuns = 0;
};

static ComPtr<ID3D12Resource> makeTex(ID3D12Device* dev, UINT w, UINT h, DXGI_FORMAT f, D3D12_RESOURCE_FLAGS flags,
                                      bool shared, D3D12_RESOURCE_STATES state) {
    D3D12_HEAP_PROPERTIES hp{};
    hp.Type = D3D12_HEAP_TYPE_DEFAULT;
    D3D12_RESOURCE_DESC d{};
    d.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
    d.Width = w;
    d.Height = h;
    d.DepthOrArraySize = 1;
    d.MipLevels = 1;
    d.Format = f;
    d.SampleDesc.Count = 1;
    d.Flags = flags;
    ComPtr<ID3D12Resource> r;
    // Committed default-heap resources start zeroed: the motion and depth inputs stay zero.
    if (FAILED(dev->CreateCommittedResource(&hp, shared ? D3D12_HEAP_FLAG_SHARED : D3D12_HEAP_FLAG_NONE, &d, state,
                                            nullptr, IID_PPV_ARGS(&r))))
        return nullptr;
    return r;
}

static void barrier(ID3D12GraphicsCommandList* l, ID3D12Resource* r, D3D12_RESOURCE_STATES a, D3D12_RESOURCE_STATES b) {
    if (a == b) return;
    D3D12_RESOURCE_BARRIER br{};
    br.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    br.Transition.pResource = r;
    br.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    br.Transition.StateBefore = a;
    br.Transition.StateAfter = b;
    l->ResourceBarrier(1, &br);
}

static ComPtr<ID3DBlob> compile(const char* entry, const char* target) {
    ComPtr<ID3DBlob> code, err;
    if (FAILED(D3DCompile(kHlsl, strlen(kHlsl), "mdtnr", nullptr, nullptr, entry, target,
                          D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, &code, &err))) {
        fail("D3DCompile %s: %s", entry, err ? (const char*)err->GetBufferPointer() : "?");
        return nullptr;
    }
    return code;
}

static bool buildPipelines(Ctx& c) {
    D3D12_DESCRIPTOR_RANGE range{};
    range.RangeType = D3D12_DESCRIPTOR_RANGE_TYPE_SRV;
    range.NumDescriptors = 3;
    D3D12_ROOT_PARAMETER param{};
    param.ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
    param.DescriptorTable.NumDescriptorRanges = 1;
    param.DescriptorTable.pDescriptorRanges = &range;
    param.ShaderVisibility = D3D12_SHADER_VISIBILITY_PIXEL;
    D3D12_STATIC_SAMPLER_DESC samp{};
    samp.Filter = D3D12_FILTER_MIN_MAG_MIP_LINEAR;
    samp.AddressU = samp.AddressV = samp.AddressW = D3D12_TEXTURE_ADDRESS_MODE_CLAMP;
    samp.MaxLOD = D3D12_FLOAT32_MAX;
    samp.ShaderVisibility = D3D12_SHADER_VISIBILITY_PIXEL;
    D3D12_ROOT_SIGNATURE_DESC rs{};
    rs.NumParameters = 1;
    rs.pParameters = &param;
    rs.NumStaticSamplers = 1;
    rs.pStaticSamplers = &samp;
    ComPtr<ID3DBlob> blob, err;
    if (FAILED(D3D12SerializeRootSignature(&rs, D3D_ROOT_SIGNATURE_VERSION_1, &blob, &err)) ||
        FAILED(c.dev->CreateRootSignature(0, blob->GetBufferPointer(), blob->GetBufferSize(), IID_PPV_ARGS(&c.rootSig)))) {
        fail("root signature");
        return false;
    }
    auto vs = compile("VSMain", "vs_5_0"), down = compile("PSDown", "ps_5_0"), up = compile("PSUp", "ps_5_0");
    if (!vs || !down || !up) return false;
    auto pso = [&](ID3DBlob* ps, DXGI_FORMAT rt, ComPtr<ID3D12PipelineState>& out) {
        D3D12_GRAPHICS_PIPELINE_STATE_DESC d{};
        d.pRootSignature = c.rootSig.Get();
        d.VS = {vs->GetBufferPointer(), vs->GetBufferSize()};
        d.PS = {ps->GetBufferPointer(), ps->GetBufferSize()};
        d.BlendState.RenderTarget[0].RenderTargetWriteMask = D3D12_COLOR_WRITE_ENABLE_ALL;
        d.SampleMask = UINT_MAX;
        d.RasterizerState.FillMode = D3D12_FILL_MODE_SOLID;
        d.RasterizerState.CullMode = D3D12_CULL_MODE_NONE;
        d.RasterizerState.DepthClipEnable = TRUE;
        d.PrimitiveTopologyType = D3D12_PRIMITIVE_TOPOLOGY_TYPE_TRIANGLE;
        d.NumRenderTargets = 1;
        d.RTVFormats[0] = rt;
        d.SampleDesc.Count = 1;
        return SUCCEEDED(c.dev->CreateGraphicsPipelineState(&d, IID_PPV_ARGS(&out)));
    };
    if (!pso(down.Get(), DXGI_FORMAT_R8G8B8A8_UNORM, c.psoDown) || !pso(up.Get(), c.format, c.psoUp)) {
        fail("pipeline state");
        return false;
    }
    return true;
}

static bool waitFence(Ctx& c, UINT64 v) {
    if (c.fence->GetCompletedValue() >= v) return true;
    if (FAILED(c.fence->SetEventOnCompletion(v, c.fenceEvent))) return false;
    return WaitForSingleObject(c.fenceEvent, 2000) == WAIT_OBJECT_0;
}

// Runs the open command list now and waits for it (creation time only).
static bool flushNow(Ctx& c) {
    if (FAILED(c.list->Close())) return false;
    ID3D12CommandList* l[] = {c.list.Get()};
    c.queue->ExecuteCommandLists(1, l);
    UINT64 v = ++c.fenceValue;
    c.queue->Signal(c.fence.Get(), v);
    return waitFence(c, v);
}

static void destroy(Ctx* c) {
    if (!c) return;
    if (c->queue && c->fence) {
        UINT64 v = ++c->fenceValue;
        c->queue->Signal(c->fence.Get(), v);
        waitFence(*c, v);
    }
    DWORD code = 0;
    if (c->feature && c->release && c->ngxInit) sehRelease(c->release, c->feature, code);
    if (c->ngxInit && c->shutdown) sehShutdown(c->shutdown, c->dev.Get(), code);
    if (c->fenceEvent) CloseHandle(c->fenceEvent);
    // The snippet stays loaded: unloading NVIDIA's DLL while its CUDA context winds down is not safe.
    delete c;
}

static bool loadSnippet(Ctx& c, const wchar_t* path) {
    c.snippet = LoadLibraryExW(path, nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
    if (!c.snippet) {
        fail("No se pudo cargar nvngx_dlssnr.dll (error %lu)", GetLastError());
        return false;
    }
    c.initExt = (ngx::InitExtFn)GetProcAddress(c.snippet, "NVSDK_NGX_D3D12_Init_Ext");
    c.createFeature = (ngx::CreateFeatureFn)GetProcAddress(c.snippet, "NVSDK_NGX_D3D12_CreateFeature");
    c.evaluate = (ngx::EvaluateFeatureFn)GetProcAddress(c.snippet, "NVSDK_NGX_D3D12_EvaluateFeature");
    c.release = (ngx::ReleaseFeatureFn)GetProcAddress(c.snippet, "NVSDK_NGX_D3D12_ReleaseFeature");
    c.shutdown = (ngx::ShutdownFn)GetProcAddress(c.snippet, "NVSDK_NGX_D3D12_Shutdown1");
    if (!c.initExt || !c.createFeature || !c.evaluate || !c.release) {
        fail("La DLL elegida no es un nvngx_dlssnr.dll (faltan funciones NGX D3D12)");
        return false;
    }
    return true;
}

// ---------------------------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------------------------
extern "C" {

__declspec(dllexport) void mdtnr_set_log(const wchar_t* path) {
    std::lock_guard<std::mutex> g(g_logMu);
    g_logPath = path ? path : L"";
}

__declspec(dllexport) int mdtnr_last_error(char* buf, int len) {
    std::lock_guard<std::mutex> g(g_logMu);
    if (buf && len > 0) strncpy_s(buf, (size_t)len, g_lastError, _TRUNCATE);
    return (int)strlen(g_lastError);
}

/// device11: MDT-FX's D3D11 device. snippetPath: the user's nvngx_dlssnr.dll. dataDir: writable folder.
/// width/height: back buffer. scale: NR resolution (0.25..1). preset: DLSSNR.Hint.Render.Preset
/// (0 NVIDIA original, 1 community quality model, 2 community performance model).
__declspec(dllexport) void* mdtnr_create(ID3D11Device* device11, const wchar_t* snippetPath, const wchar_t* dataDir,
                                         unsigned width, unsigned height, float scale, int preset) {
    g_lastError[0] = 0;
    if (!device11 || !snippetPath || width < 16 || height < 16) {
        fail("argumentos inválidos");
        return nullptr;
    }
    Ctx* c = new Ctx();
    c->width = width;
    c->height = height;
    if (scale < 0.25f) scale = 0.25f;
    if (scale > 1.0f) scale = 1.0f;
    c->nrW = std::max(16u, (UINT)(width * scale + 0.5f)) & ~1u;
    c->nrH = std::max(16u, (UINT)(height * scale + 0.5f)) & ~1u;
    c->preset = preset;
    logf("create %ux%u nr=%ux%u preset=%d", width, height, c->nrW, c->nrH, preset);

    if (FAILED(device11->QueryInterface(IID_PPV_ARGS(&c->dev11)))) {
        fail("D3D11.4 no disponible (fences compartidos)");
        destroy(c);
        return nullptr;
    }
    // Same adapter as the D3D11 device.
    ComPtr<IDXGIDevice> dxgiDev;
    ComPtr<IDXGIAdapter> adapter;
    DXGI_ADAPTER_DESC ad{};
    if (FAILED(device11->QueryInterface(IID_PPV_ARGS(&dxgiDev))) || FAILED(dxgiDev->GetAdapter(&adapter)) ||
        FAILED(adapter->GetDesc(&ad))) {
        fail("no se pudo leer el adaptador");
        destroy(c);
        return nullptr;
    }
    char name[128] = {};
    WideCharToMultiByte(CP_UTF8, 0, ad.Description, -1, name, sizeof(name) - 1, nullptr, nullptr);
    logf("adapter %s vendor=0x%04X device=0x%04X", name, ad.VendorId, ad.DeviceId);
    const int pass = passthrough();
    if (pass) logf("TEST passthrough=%d (no NVIDIA DLL)", pass);
    if (ad.VendorId != 0x10DE && !pass) {
        fail("Esta ruta de DLSS 5 es solo para tarjetas NVIDIA (adaptador: %s)", name);
        destroy(c);
        return nullptr;
    }
    if (FAILED(D3D12CreateDevice(adapter.Get(), D3D_FEATURE_LEVEL_12_0, IID_PPV_ARGS(&c->dev)))) {
        fail("D3D12CreateDevice falló");
        destroy(c);
        return nullptr;
    }
    D3D12_COMMAND_QUEUE_DESC qd{};
    qd.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    qd.Priority = D3D12_COMMAND_QUEUE_PRIORITY_HIGH;
    if (FAILED(c->dev->CreateCommandQueue(&qd, IID_PPV_ARGS(&c->queue)))) {
        fail("CreateCommandQueue");
        destroy(c);
        return nullptr;
    }
    for (auto& s : c->slots)
        if (FAILED(c->dev->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, IID_PPV_ARGS(&s.alloc)))) {
            fail("CreateCommandAllocator");
            destroy(c);
            return nullptr;
        }
    if (FAILED(c->dev->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, c->slots[0].alloc.Get(), nullptr,
                                         IID_PPV_ARGS(&c->list)))) {
        fail("CreateCommandList");
        destroy(c);
        return nullptr;
    }
    // Shared fence D3D12 <-> D3D11.
    HANDLE fh = nullptr;
    if (FAILED(c->dev->CreateFence(0, D3D12_FENCE_FLAG_SHARED, IID_PPV_ARGS(&c->fence))) ||
        FAILED(c->dev->CreateSharedHandle(c->fence.Get(), nullptr, GENERIC_ALL, nullptr, &fh)) ||
        FAILED(c->dev11->OpenSharedFence(fh, IID_PPV_ARGS(&c->fence11)))) {
        if (fh) CloseHandle(fh);
        fail("fence compartido D3D11/D3D12");
        destroy(c);
        return nullptr;
    }
    CloseHandle(fh);
    c->fenceEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);

    // Textures.
    const auto RT = D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET;
    const auto UAV = D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS;
    // D3D11 only opens a shared D3D12 texture that it could have created as shareable: it needs a bind flag.
    c->in12 = makeTex(c->dev.Get(), width, height, c->format, RT, true, D3D12_RESOURCE_STATE_COMMON);
    c->out12 = makeTex(c->dev.Get(), width, height, c->format, RT, true, D3D12_RESOURCE_STATE_COMMON);
    c->proxy = makeTex(c->dev.Get(), c->nrW, c->nrH, DXGI_FORMAT_R8G8B8A8_UNORM, (D3D12_RESOURCE_FLAGS)(RT | UAV), false,
                       D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE);
    c->neural = makeTex(c->dev.Get(), c->nrW, c->nrH, DXGI_FORMAT_R8G8B8A8_UNORM, UAV, false,
                        D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE);
    c->motion = makeTex(c->dev.Get(), c->nrW, c->nrH, DXGI_FORMAT_R16G16_FLOAT, D3D12_RESOURCE_FLAG_NONE, false,
                        D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
    c->depth = makeTex(c->dev.Get(), c->nrW, c->nrH, DXGI_FORMAT_R32_FLOAT, D3D12_RESOURCE_FLAG_NONE, false,
                       D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
    if (!c->in12 || !c->out12 || !c->proxy || !c->neural || !c->motion || !c->depth) {
        fail("no se pudieron crear las texturas (VRAM)");
        destroy(c);
        return nullptr;
    }
    auto open11 = [&](ID3D12Resource* r, ComPtr<ID3D11Texture2D>& out) {
        HANDLE h = nullptr;
        HRESULT hr = c->dev->CreateSharedHandle(r, nullptr, GENERIC_ALL, nullptr, &h);
        if (FAILED(hr)) { logf("CreateSharedHandle hr=0x%08lX", (unsigned long)hr); return false; }
        hr = c->dev11->OpenSharedResource1(h, IID_PPV_ARGS(&out));
        CloseHandle(h);
        if (FAILED(hr)) logf("OpenSharedResource1 hr=0x%08lX", (unsigned long)hr);
        return SUCCEEDED(hr);
    };
    if (!open11(c->in12.Get(), c->in11) || !open11(c->out12.Get(), c->out11)) {
        fail("texturas compartidas D3D11/D3D12");
        destroy(c);
        return nullptr;
    }

    // Descriptors.
    D3D12_DESCRIPTOR_HEAP_DESC hd{};
    hd.Type = D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV;
    hd.NumDescriptors = 3;
    hd.Flags = D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
    D3D12_DESCRIPTOR_HEAP_DESC rd{};
    rd.Type = D3D12_DESCRIPTOR_HEAP_TYPE_RTV;
    rd.NumDescriptors = 2;
    if (FAILED(c->dev->CreateDescriptorHeap(&hd, IID_PPV_ARGS(&c->srvHeap))) ||
        FAILED(c->dev->CreateDescriptorHeap(&rd, IID_PPV_ARGS(&c->rtvHeap)))) {
        fail("descriptor heaps");
        destroy(c);
        return nullptr;
    }
    c->srvInc = c->dev->GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    c->rtvInc = c->dev->GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_RTV);
    auto srv = c->srvHeap->GetCPUDescriptorHandleForHeapStart();
    ID3D12Resource* srvs[3] = {c->in12.Get(), c->neural.Get(), c->proxy.Get()};
    for (int i = 0; i < 3; ++i) {
        c->dev->CreateShaderResourceView(srvs[i], nullptr, srv);
        srv.ptr += c->srvInc;
    }
    auto rtv = c->rtvHeap->GetCPUDescriptorHandleForHeapStart();
    c->dev->CreateRenderTargetView(c->proxy.Get(), nullptr, rtv);
    rtv.ptr += c->rtvInc;
    c->dev->CreateRenderTargetView(c->out12.Get(), nullptr, rtv);

    if (!buildPipelines(*c)) {
        destroy(c);
        return nullptr;
    }

    // Timestamps: two per slot.
    D3D12_QUERY_HEAP_DESC qh{};
    qh.Type = D3D12_QUERY_HEAP_TYPE_TIMESTAMP;
    qh.Count = 3 * 2 * 2;
    D3D12_HEAP_PROPERTIES rb{};
    rb.Type = D3D12_HEAP_TYPE_READBACK;
    D3D12_RESOURCE_DESC bd{};
    bd.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
    bd.Width = qh.Count * sizeof(UINT64);
    bd.Height = bd.DepthOrArraySize = bd.MipLevels = 1;
    bd.SampleDesc.Count = 1;
    bd.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
    UINT64 freq = 0;
    if (SUCCEEDED(c->dev->CreateQueryHeap(&qh, IID_PPV_ARGS(&c->queries))) &&
        SUCCEEDED(c->dev->CreateCommittedResource(&rb, D3D12_HEAP_FLAG_NONE, &bd, D3D12_RESOURCE_STATE_COPY_DEST, nullptr,
                                                  IID_PPV_ARGS(&c->queryReadback))) &&
        SUCCEEDED(c->queue->GetTimestampFrequency(&freq)))
        c->tsFreq = (double)freq;

    if (pass) {
        c->list->Close();
        c->feature = reinterpret_cast<ngx::Handle*>(c);  // non-null marker, never passed to NGX
        logf("ready (test)");
        return c;
    }
    // NVIDIA's NR snippet.
    if (!loadSnippet(*c, snippetPath)) {
        destroy(c);
        return nullptr;
    }
    DWORD code = 0;
    int r = sehInit(c->initExt, dataDir ? dataDir : L".", c->dev.Get(), code);
    logf("Init_Ext result=0x%08X seh=0x%08lX", (unsigned)r, code);
    if (code || !ngx::ok(r)) {
        fail("DLSS 5 no se pudo iniciar (Init 0x%08X, excepción 0x%08lX): revisa que la DLL sea compatible con tu RTX y el driver",
             (unsigned)r, code);
        destroy(c);
        return nullptr;
    }
    c->ngxInit = true;

    // Create Feature 18.
    auto* p = &c->createParams.base;
    auto& v = *p->vtbl;
    v.SetUInt(p, "DLSSNR.Width", c->nrW);
    v.SetUInt(p, "DLSSNR.Height", c->nrH);
    v.SetUInt(p, "DLSSNR.InputWidth", c->nrW);
    v.SetUInt(p, "DLSSNR.InputHeight", c->nrH);
    v.SetUInt(p, "DLSSNR.OutputWidth", c->nrW);
    v.SetUInt(p, "DLSSNR.OutputHeight", c->nrH);
    v.SetUInt(p, "DLSSNR.Output.Width", c->nrW);
    v.SetUInt(p, "DLSSNR.Output.Height", c->nrH);
    v.SetUInt(p, "DLSSNR.Upscaling", 0);
    v.SetFloat(p, "DLSSNR.Scale", 1.0f);
    v.SetFloat(p, "DLSSNR.ScalingRatio", 1.0f);
    v.SetVoidPtr(p, "DLSSNRComputeScalingRatioCallback", (void*)&scalingRatioCallback);
    v.SetInt(p, "DLSSNR.Hint.Render.Preset", preset);
    v.SetUInt(p, "Width", c->nrW);
    v.SetUInt(p, "Height", c->nrH);
    v.SetInt(p, "PerfQualityValue", 1);
    v.SetUInt(p, "CreationNodeMask", 1);
    v.SetUInt(p, "VisibilityNodeMask", 1);
    r = sehCreate(c->createFeature, c->list.Get(), p, &c->feature, code);
    logf("CreateFeature(18) result=0x%08X seh=0x%08lX handle=%p", (unsigned)r, code, (void*)c->feature);
    if (code || !ngx::ok(r) || !c->feature) {
        fail("DLSS 5 no se pudo crear (0x%08X, excepción 0x%08lX): la DLL no admite esta tarjeta o este modo", (unsigned)r,
             code);
        c->list->Close();
        destroy(c);
        return nullptr;
    }
    if (!flushNow(*c)) {
        fail("la GPU no terminó la creación de DLSS 5");
        destroy(c);
        return nullptr;
    }
    logf("ready");
    return c;
}

/// Runs NR on `backbuffer` in place. Returns 1 on success, 0 when the frame was left untouched.
__declspec(dllexport) int mdtnr_process(void* handle, ID3D11DeviceContext* ctx11, ID3D11Texture2D* backbuffer,
                                        const MdtNrControls* ctrl) {
    Ctx* c = (Ctx*)handle;
    if (!c || !ctx11 || !backbuffer || !c->feature) return 0;
    ComPtr<ID3D11DeviceContext4> ctx4;
    if (FAILED(ctx11->QueryInterface(IID_PPV_ARGS(&ctx4)))) return 0;

    Slot& s = c->slots[c->slotIdx];
    // Frame N-3 must be done with this allocator (normally long finished).
    if (s.doneValue && !waitFence(*c, s.doneValue)) {
        fail("la GPU no responde (DLSS 5)");
        return 0;
    }
    // Read this slot's timestamps from its previous use.
    if (c->tsFreq > 0 && s.doneValue) {
        UINT64* t = nullptr;
        D3D12_RANGE rr{c->slotIdx * 4 * sizeof(UINT64), (c->slotIdx * 4 + 4) * sizeof(UINT64)};
        if (SUCCEEDED(c->queryReadback->Map(0, &rr, (void**)&t)) && t) {
            const UINT64* q = t + c->slotIdx * 4;
            if (q[3] > q[0]) c->gpuMs = c->gpuMs * 0.9f + (float)((q[3] - q[0]) * 1000.0 / c->tsFreq) * 0.1f;
            if (q[2] > q[1]) c->nrMs = c->nrMs * 0.9f + (float)((q[2] - q[1]) * 1000.0 / c->tsFreq) * 0.1f;
            D3D12_RANGE none{0, 0};
            c->queryReadback->Unmap(0, &none);
        }
    }

    // D3D11 -> shared input.
    ctx11->CopyResource(c->in11.Get(), backbuffer);
    UINT64 ready = ++c->fenceValue;
    ctx4->Signal(c->fence11.Get(), ready);

    s.alloc->Reset();
    c->list->Reset(s.alloc.Get(), nullptr);
    c->queue->Wait(c->fence.Get(), ready);
    auto* l = c->list.Get();
    const UINT q0 = c->slotIdx * 4;
    if (c->queries) l->EndQuery(c->queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, q0);

    ID3D12DescriptorHeap* heaps[] = {c->srvHeap.Get()};
    auto gpuSrv = c->srvHeap->GetGPUDescriptorHandleForHeapStart();
    auto rtv = c->rtvHeap->GetCPUDescriptorHandleForHeapStart();
    auto rtvOut = rtv;
    rtvOut.ptr += c->rtvInc;

    // Half / third rate: on the frames in between, proxy and neural keep the last NR result and only the
    // residual is re-applied to the new frame (step 3).
    const int interval = ctrl && ctrl->interval > 1 ? std::min(ctrl->interval, 4) : 1;
    const bool runNr = c->firstFrame || (c->frames % (UINT64)interval) == 0;
    if (!runNr) {
        if (c->queries) {
            l->EndQuery(c->queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, q0 + 1);
            l->EndQuery(c->queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, q0 + 2);
        }
        barrier(l, c->in12.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE);
    } else {
    // 1. downscale into the proxy
    barrier(l, c->in12.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE);
    barrier(l, c->proxy.Get(), D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_RENDER_TARGET);
    l->SetDescriptorHeaps(1, heaps);
    l->SetGraphicsRootSignature(c->rootSig.Get());
    l->SetGraphicsRootDescriptorTable(0, gpuSrv);
    l->IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
    D3D12_VIEWPORT vp{0, 0, (float)c->nrW, (float)c->nrH, 0, 1};
    D3D12_RECT sc{0, 0, (LONG)c->nrW, (LONG)c->nrH};
    l->RSSetViewports(1, &vp);
    l->RSSetScissorRects(1, &sc);
    l->OMSetRenderTargets(1, &rtv, FALSE, nullptr);
    l->SetPipelineState(c->psoDown.Get());
    l->DrawInstanced(3, 1, 0, 0);

    // 2. Feature 18
    barrier(l, c->proxy.Get(), D3D12_RESOURCE_STATE_RENDER_TARGET, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
    barrier(l, c->neural.Get(), D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
    if (c->queries) l->EndQuery(c->queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, q0 + 1);
    auto* p = &c->evalParams.base;
    auto& v = *p->vtbl;
    v.SetD3D12Resource(p, "DLSSNR.Color", c->proxy.Get());
    v.SetD3D12Resource(p, "DLSSNR.Output", c->neural.Get());
    v.SetD3D12Resource(p, "DLSSNR.MVec", c->motion.Get());
    v.SetD3D12Resource(p, "DLSSNR.Depth", c->depth.Get());
    for (const char* k : {"DLSSNR.ColorSubrect", "DLSSNR.OutputSubrect", "DLSSNR.MVecSubrect", "DLSSNR.DepthSubrect"}) {
        std::string b(k);
        v.SetUInt(p, (b + "BaseX").c_str(), 0);
        v.SetUInt(p, (b + "BaseY").c_str(), 0);
        v.SetUInt(p, (b + "Width").c_str(), c->nrW);
        v.SetUInt(p, (b + "Height").c_str(), c->nrH);
    }
    v.SetFloat(p, "DLSSNR.MVecScaleX", 1.0f);
    v.SetFloat(p, "DLSSNR.MVecScaleY", 1.0f);
    v.SetInt(p, "DLSSNR.DepthInverted", 1);
    v.SetInt(p, "DLSSNR.Enabled", 1);
    v.SetInt(p, "DLSSNR.Reset", (c->firstFrame || (ctrl && ctrl->reset)) ? 1 : 0);
    v.SetInt(p, "DLSSNR.Style", ctrl ? ctrl->style : 0);
    v.SetFloat(p, "DLSSNR.Intensity", ctrl ? ctrl->intensity : 1.0f);
    v.SetFloat(p, "DLSSNR.LocalToneStrength", ctrl ? ctrl->localTone : 1.0f);
    v.SetFloat(p, "DLSSNR.LocalStructureStrength", ctrl ? ctrl->localStructure : 1.0f);
    v.SetFloat(p, "DLSSNR.SkinStructureStrength", 1.0f);
    v.SetInt(p, "DLSSNR.UseAutoMask", 0);
    v.SetInt(p, "DLSSNR.UICorrection", 0);
    DWORD code = 0;
    int r = ngx::Success;
    if (const int pass = passthrough()) {
        if (pass == 1) {
            barrier(l, c->proxy.Get(), D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_COPY_SOURCE);
            barrier(l, c->neural.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_DEST);
            l->CopyResource(c->neural.Get(), c->proxy.Get());
            barrier(l, c->proxy.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
            barrier(l, c->neural.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        }
    } else {
        r = sehEval(c->evaluate, l, c->feature, p, code);
    }
    if (code || !ngx::ok(r)) {
        // Close and drop the list; the frame stays as MDT-FX made it.
        l->Close();
        fail("DLSS 5 falló al procesar (0x%08X, excepción 0x%08lX)", (unsigned)r, code);
        // Keep D3D11 from waiting on a value that will never be signalled.
        c->queue->Signal(c->fence.Get(), c->fenceValue);
        return 0;
    }
    if (c->queries) l->EndQuery(c->queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, q0 + 2);
    barrier(l, c->neural.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE);
    barrier(l, c->proxy.Get(), D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE);
    ++c->nrRuns;
    }  // runNr

    // 3. residual upsample into the shared output (NR may have changed heaps/root state)
    barrier(l, c->out12.Get(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_RENDER_TARGET);
    l->SetDescriptorHeaps(1, heaps);
    l->SetGraphicsRootSignature(c->rootSig.Get());
    l->SetGraphicsRootDescriptorTable(0, gpuSrv);
    l->IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
    D3D12_VIEWPORT vpf{0, 0, (float)c->width, (float)c->height, 0, 1};
    D3D12_RECT scf{0, 0, (LONG)c->width, (LONG)c->height};
    l->RSSetViewports(1, &vpf);
    l->RSSetScissorRects(1, &scf);
    l->OMSetRenderTargets(1, &rtvOut, FALSE, nullptr);
    l->SetPipelineState(c->psoUp.Get());
    l->DrawInstanced(3, 1, 0, 0);
    barrier(l, c->out12.Get(), D3D12_RESOURCE_STATE_RENDER_TARGET, D3D12_RESOURCE_STATE_COMMON);
    barrier(l, c->in12.Get(), D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_COMMON);
    if (c->queries) {
        l->EndQuery(c->queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, q0 + 3);
        l->ResolveQueryData(c->queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, q0, 4, c->queryReadback.Get(), q0 * sizeof(UINT64));
    }
    if (FAILED(l->Close())) {
        fail("command list");
        c->queue->Signal(c->fence.Get(), c->fenceValue);
        return 0;
    }
    ID3D12CommandList* lists[] = {l};
    c->queue->ExecuteCommandLists(1, lists);
    UINT64 done = ++c->fenceValue;
    c->queue->Signal(c->fence.Get(), done);
    s.doneValue = done;
    c->slotIdx = (c->slotIdx + 1) % 3;
    c->firstFrame = false;

    // D3D11 waits on the GPU (not the CPU) and copies the result back.
    ctx4->Wait(c->fence11.Get(), done);
    ctx11->CopyResource(backbuffer, c->out11.Get());
    if (++c->frames == 1 || c->frames % 600 == 0)
        logf("frame %llu gpu=%.2fms nr=%.2fms interval=%d nr_runs=%llu", c->frames, c->gpuMs, c->nrMs, interval, c->nrRuns);
    return 1;
}

/// Total GPU ms of the NR stage (downscale + NR + upsample) and of the network alone, smoothed.
__declspec(dllexport) void mdtnr_timings(void* handle, float* total, float* network) {
    Ctx* c = (Ctx*)handle;
    if (total) *total = c ? c->gpuMs : 0.f;
    if (network) *network = c ? c->nrMs : 0.f;
}

__declspec(dllexport) void mdtnr_destroy(void* handle) { destroy((Ctx*)handle); }

}  // extern "C"
