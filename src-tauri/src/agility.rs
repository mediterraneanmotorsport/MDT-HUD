//! DirectX 12 Agility SDK 1.621 + Shader Model 6.10 (plan step 4).
//!
//! Deliberately NOT the global `D3D12SDKVersion`/`D3D12SDKPath` exports: those switch every
//! D3D12 device in the process (FSR/XeSS bridges included) to 1.621, and when the DLL is missing
//! `D3D12CreateDevice` fails outright (0x887E0003, verified). Instead, only our own devices are
//! created through `ID3D12SDKConfiguration1::CreateDeviceFactory(621, <exe>\D3D12\)`; everything
//! else keeps the OS runtime. If the factory fails, `create_device` falls back to the OS runtime.
//!
//! `probe()` reports what the machine actually supports: the runtime that was used, the highest
//! shader model, the LinAlg tier (`D3D12_FEATURE_LINEAR_ALGEBRA_SUPPORT`), and whether the driver
//! accepts a compiled SM 6.10 compute PSO. This decides the fast (LinAlg) vs fallback backend.

/// `D3D12_SDK_VERSION` of the vendored Agility SDK (d3d12.h, 1.621.0).
pub const AGILITY_SDK_VERSION: u32 = 621;

/// SM 6.x shaders compiled by build.rs with the vendored DXC (`None` if DXC was missing).
pub mod shaders {
    include!(concat!(env!("OUT_DIR"), "/shaders.rs"));
}

#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct D3d12Caps {
    pub adapter: String,
    /// Full path of the D3D12Core.dll that was loaded.
    pub runtime_path: String,
    /// True when the runtime came from our `.\D3D12\` folder (Agility SDK active).
    pub agility_runtime: bool,
    pub highest_shader_model: String,
    pub sm_6_10: bool,
    /// Raw `D3D12_LINEAR_ALGEBRA_TIER` (0 = not supported, 0x10 = tier 1.0).
    pub linalg_tier: u32,
    pub linalg: bool,
    /// Result of creating a compute PSO from `shaders/probe_sm610.hlsl`.
    pub sm610_pso: String,
    pub error: String,
}

#[cfg(not(target_os = "windows"))]
pub fn probe() -> D3d12Caps {
    D3d12Caps { error: "D3D12 solo en Windows".into(), ..Default::default() }
}

#[cfg(target_os = "windows")]
pub fn probe() -> D3d12Caps {
    let mut caps = D3d12Caps::default();
    if let Err(e) = win::probe_into(&mut caps) {
        caps.error = e;
    }
    caps
}

#[cfg(target_os = "windows")]
mod win {
    use super::D3d12Caps;
    use std::ffi::c_void;
    use std::mem::ManuallyDrop;

    use windows::Win32::Graphics::Direct3D::{ID3DBlob, D3D_FEATURE_LEVEL_12_0};
    use windows::Win32::Graphics::Direct3D12::*;
    use windows::Win32::Graphics::Dxgi::*;


    /// `D3D12_FEATURE_LINEAR_ALGEBRA_SUPPORT` (Agility 1.621 d3d12.h).
    const FEATURE_LINEAR_ALGEBRA_SUPPORT: i32 = 77;
    /// `D3D_SHADER_MODEL_6_10`.
    const SHADER_MODEL_6_10: i32 = 0x6a;

    pub enum Runtime {
        /// Device from the vendored Agility runtime; the folder it was loaded from.
        Agility(String),
        /// Device from the OS runtime; why the Agility factory was not used.
        System(String),
    }
    impl Runtime {
        pub fn is_agility(&self) -> bool {
            matches!(self, Runtime::Agility(_))
        }
    }

    /// `<exe dir>\D3D12\` if it holds D3D12Core.dll.
    fn agility_dir() -> Option<std::path::PathBuf> {
        let dir = std::env::current_exe().ok()?.parent()?.join("D3D12");
        dir.join("D3D12Core.dll").is_file().then_some(dir)
    }

    /// Creates a D3D12 device on the Agility 1.621 runtime via an independent device factory
    /// (no process-wide effect), falling back to the OS runtime.
    pub fn create_device(adapter: &IDXGIAdapter1) -> Result<(ID3D12Device, Runtime), String> {
        unsafe {
            let why = match agility_dir() {
                None => "no hay D3D12\\D3D12Core.dll junto al exe".to_string(),
                Some(dir) => {
                    let path = format!("{}\\\0", dir.display());
                    let res = (|| -> windows::core::Result<ID3D12Device> {
                        let mut cfg: Option<ID3D12SDKConfiguration1> = None;
                        D3D12GetInterface(&CLSID_D3D12SDKConfiguration, &mut cfg)?;
                        let cfg = cfg.ok_or_else(windows::core::Error::empty)?;
                        let factory: ID3D12DeviceFactory = cfg.CreateDeviceFactory(
                            super::AGILITY_SDK_VERSION,
                            windows::core::PCSTR(path.as_ptr()),
                        )?;
                        let mut dev: Option<ID3D12Device> = None;
                        factory.CreateDevice(adapter, D3D_FEATURE_LEVEL_12_0, &mut dev)?;
                        dev.ok_or_else(windows::core::Error::empty)
                    })();
                    match res {
                        Ok(dev) => return Ok((dev, Runtime::Agility(dir.display().to_string()))),
                        Err(e) => format!("factory Agility falló: {e}"),
                    }
                }
            };
            let mut dev: Option<ID3D12Device> = None;
            D3D12CreateDevice(adapter, D3D_FEATURE_LEVEL_12_0, &mut dev)
                .map_err(|e| format!("D3D12CreateDevice: {e}"))?;
            Ok((dev.ok_or("ID3D12Device nulo")?, Runtime::System(why)))
        }
    }

    pub fn probe_into(caps: &mut D3d12Caps) -> Result<(), String> {
        unsafe {
            // Discrete GPU first (this machine also has an iGPU).
            let factory: IDXGIFactory6 = CreateDXGIFactory1().map_err(|e| format!("DXGI factory: {e}"))?;
            let adapter: IDXGIAdapter1 = factory
                .EnumAdapterByGpuPreference(0, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE)
                .map_err(|e| format!("EnumAdapterByGpuPreference: {e}"))?;
            if let Ok(desc) = adapter.GetDesc1() {
                let n = desc.Description.iter().position(|&c| c == 0).unwrap_or(desc.Description.len());
                caps.adapter = String::from_utf16_lossy(&desc.Description[..n]);
            }

            let (device, runtime) = create_device(&adapter)?;
            caps.agility_runtime = runtime.is_agility();
            caps.runtime_path = match runtime {
                Runtime::Agility(p) => p,
                Runtime::System(why) => format!("sistema ({why})"),
            };

            // Highest shader model: ask from 6.10 down (older runtimes reject unknown values).
            for sm in (0x60..=SHADER_MODEL_6_10).rev() {
                let mut data = D3D12_FEATURE_DATA_SHADER_MODEL { HighestShaderModel: D3D_SHADER_MODEL(sm) };
                if device
                    .CheckFeatureSupport(
                        D3D12_FEATURE_SHADER_MODEL,
                        &mut data as *mut _ as *mut c_void,
                        std::mem::size_of_val(&data) as u32,
                    )
                    .is_ok()
                {
                    let v = data.HighestShaderModel.0;
                    caps.highest_shader_model = format!("{}.{}", v >> 4, v & 0xF);
                    caps.sm_6_10 = v >= SHADER_MODEL_6_10;
                    break;
                }
            }

            let mut tier: u32 = 0;
            if device
                .CheckFeatureSupport(
                    D3D12_FEATURE(FEATURE_LINEAR_ALGEBRA_SUPPORT),
                    &mut tier as *mut u32 as *mut c_void,
                    std::mem::size_of::<u32>() as u32,
                )
                .is_ok()
            {
                caps.linalg_tier = tier;
                caps.linalg = tier >= 0x10;
            }

            caps.sm610_pso = match super::shaders::PROBE_SM610 {
                None => "sin compilar (falta DXC)".into(),
                Some(_) if !caps.sm_6_10 => "omitido (el dispositivo no admite SM 6.10)".into(),
                Some(cso) => match create_probe_pso(&device, cso) {
                    Ok(()) => "ok".into(),
                    Err(e) => e,
                },
            };
        }
        Ok(())
    }

    unsafe fn create_probe_pso(device: &ID3D12Device, cso: &[u8]) -> Result<(), String> {
        // Root signature: one root UAV at u0, matching probe_sm610.hlsl.
        let param = D3D12_ROOT_PARAMETER {
            ParameterType: D3D12_ROOT_PARAMETER_TYPE_UAV,
            Anonymous: D3D12_ROOT_PARAMETER_0 {
                Descriptor: D3D12_ROOT_DESCRIPTOR { ShaderRegister: 0, RegisterSpace: 0 },
            },
            ShaderVisibility: D3D12_SHADER_VISIBILITY_ALL,
        };
        let rs_desc = D3D12_ROOT_SIGNATURE_DESC {
            NumParameters: 1,
            pParameters: &param,
            ..Default::default()
        };
        let mut blob: Option<ID3DBlob> = None;
        let mut err: Option<ID3DBlob> = None;
        D3D12SerializeRootSignature(&rs_desc, D3D_ROOT_SIGNATURE_VERSION_1, &mut blob, Some(&mut err))
            .map_err(|e| format!("root signature: {e}"))?;
        let blob = blob.ok_or("root signature vacía")?;
        let bytes = std::slice::from_raw_parts(blob.GetBufferPointer() as *const u8, blob.GetBufferSize());
        let rs: ID3D12RootSignature = device
            .CreateRootSignature(0, bytes)
            .map_err(|e| format!("CreateRootSignature: {e}"))?;

        let desc = D3D12_COMPUTE_PIPELINE_STATE_DESC {
            pRootSignature: ManuallyDrop::new(Some(rs.clone())),
            CS: D3D12_SHADER_BYTECODE { pShaderBytecode: cso.as_ptr() as *const c_void, BytecodeLength: cso.len() },
            ..Default::default()
        };
        let res: windows::core::Result<ID3D12PipelineState> = device.CreateComputePipelineState(&desc);
        let _ = ManuallyDrop::into_inner(desc.pRootSignature);
        res.map(|_pso| ()).map_err(|e| format!("CreateComputePipelineState: {e}"))
    }
}
