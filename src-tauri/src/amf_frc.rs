//! Native DirectX 11 wrapper for AMD AMF FRC (Fluid Motion Frames / Hardware Frame Generation).
//! Uses `C:\Windows\System32\amfrt64.dll` directly from the user's AMD Adrenalin driver.

#[cfg(target_os = "windows")]
pub mod win {
    use std::ffi::{c_char, c_void, CStr};
    use windows::core::Interface;
    use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D};

    extern "C" {
        fn mdt_amf_frc_is_available() -> i32;
        fn mdt_amf_frc_create(
            d3d11_device: *mut c_void,
            width: u32,
            height: u32,
            profile: i32,
            perf_search: i32,
            err_buf: *mut c_char,
            err_cap: u32,
        ) -> *mut c_void;
        fn mdt_amf_frc_submit_and_copy(
            handle: *mut c_void,
            d3d11_ctx: *mut c_void,
            src_tex: *mut c_void,
            dst_tex: *mut c_void,
            pts_100ns: i64,
        ) -> i32;
        fn mdt_amf_frc_destroy(handle: *mut c_void);
        fn mdt_amf_sr_create(
            d3d11_device: *mut c_void,
            width: u32,
            height: u32,
            algo: i32,
            sharpness: f32,
            err_buf: *mut c_char,
            err_cap: u32,
        ) -> *mut c_void;
        fn mdt_amf_sr_apply(
            handle: *mut c_void,
            d3d11_ctx: *mut c_void,
            src_tex: *mut c_void,
            dst_tex: *mut c_void,
            sharpness: f32,
        ) -> i32;
        fn mdt_amf_sr_destroy(handle: *mut c_void);
    }

    pub fn is_available() -> bool {
        unsafe { mdt_amf_frc_is_available() != 0 }
    }

    pub struct AmfFrcDx11 {
        handle: *mut c_void,
        pub profile: u8,
        pub perf_search: bool,
    }

    impl AmfFrcDx11 {
        /// Initializes AMD AMF FRC on the given DX11 device at native resolution.
        /// `profile`: 0 = Low, 1 = High, 2 = Super (recommended on RX 9070 XT / 1440p+).
        pub fn try_new(
            device: &ID3D11Device,
            width: u32,
            height: u32,
            profile: u8,
            perf_search: bool,
        ) -> Result<Self, String> {
            let mut err_buf = [0u8; 256];
            let handle = unsafe {
                mdt_amf_frc_create(
                    device.as_raw(),
                    width,
                    height,
                    profile.min(2) as i32,
                    if perf_search { 1 } else { 0 },
                    err_buf.as_mut_ptr() as *mut c_char,
                    err_buf.len() as u32,
                )
            };
            if handle.is_null() {
                let msg = unsafe { CStr::from_ptr(err_buf.as_ptr() as *const c_char) }
                    .to_string_lossy()
                    .into_owned();
                return Err(if msg.is_empty() {
                    "AMF FRC no se pudo inicializar".to_string()
                } else {
                    msg
                });
            }
            Ok(Self {
                handle,
                profile: profile.min(2),
                perf_search,
            })
        }

        /// Submits `src_tex` to AMD AMF FRC on GPU and copies the interpolated midpoint frame
        /// directly into `dst_tex` (zero CPU readback). Returns `true` when an interpolated
        /// frame was written into `dst_tex`.
        pub fn submit_and_copy(
            &mut self,
            ctx: &ID3D11DeviceContext,
            src_tex: &ID3D11Texture2D,
            dst_tex: &ID3D11Texture2D,
            pts_100ns: i64,
        ) -> bool {
            unsafe {
                mdt_amf_frc_submit_and_copy(
                    self.handle,
                    ctx.as_raw(),
                    src_tex.as_raw(),
                    dst_tex.as_raw(),
                    pts_100ns,
                ) > 0
            }
        }
    }

    impl Drop for AmfFrcDx11 {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe { mdt_amf_frc_destroy(self.handle) };
                self.handle = std::ptr::null_mut();
            }
        }
    }

    /// AMD AMF HQScaler (VideoSR 1.1 / FSR 1.0) — Native DX11 hardware super-resolution & sharpening.
    pub struct AmfSrDx11 {
        handle: *mut c_void,
        pub algo: u8,
    }

    impl AmfSrDx11 {
        /// `algo`: 1 = AMD FSR 1.0 / VideoSR 1.0, 2 = AMD VideoSR 1.1
        pub fn try_new(
            device: &ID3D11Device,
            width: u32,
            height: u32,
            algo: u8,
            sharpness: f32,
        ) -> Result<Self, String> {
            let mut err_buf = [0u8; 256];
            let handle = unsafe {
                mdt_amf_sr_create(
                    device.as_raw(),
                    width,
                    height,
                    algo as i32,
                    sharpness.clamp(0.0, 2.0),
                    err_buf.as_mut_ptr() as *mut c_char,
                    err_buf.len() as u32,
                )
            };
            if handle.is_null() {
                let msg = unsafe { CStr::from_ptr(err_buf.as_ptr() as *const c_char) }
                    .to_string_lossy()
                    .into_owned();
                return Err(if msg.is_empty() {
                    "AMF VideoSR no se pudo inicializar".to_string()
                } else {
                    msg
                });
            }
            Ok(Self { handle, algo })
        }

        pub fn apply(
            &mut self,
            ctx: &ID3D11DeviceContext,
            src_tex: &ID3D11Texture2D,
            dst_tex: &ID3D11Texture2D,
            sharpness: f32,
        ) -> bool {
            unsafe {
                mdt_amf_sr_apply(
                    self.handle,
                    ctx.as_raw(),
                    src_tex.as_raw(),
                    dst_tex.as_raw(),
                    sharpness.clamp(0.0, 2.0),
                ) > 0
            }
        }
    }

    impl Drop for AmfSrDx11 {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe { mdt_amf_sr_destroy(self.handle) };
                self.handle = std::ptr::null_mut();
            }
        }
    }
}
