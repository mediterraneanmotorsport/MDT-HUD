//! Window capture of Le Mans Ultimate via Windows.Graphics.Capture (WGC).
//!
//! Unlike DXGI Desktop Duplication (one monitor per `IDXGIOutputDuplication`), WGC captures a
//! single HWND wherever it is, so a borderless LMU window stretched over 2-3 monitors arrives as
//! one texture. Read-only OS API: nothing is injected into the game.

#[cfg(target_os = "windows")]
pub mod win {
    use std::ffi::c_void;

    use windows::core::{factory, Interface};
    use windows::Foundation::TypedEventHandler;
    use windows::Graphics::Capture::{
        Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
    };
    use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
    use windows::Graphics::DirectX::DirectXPixelFormat;
    use windows::Graphics::SizeInt32;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, RECT, WAIT_OBJECT_0};
    use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_BOX};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForSingleObject};
    use windows::Win32::System::WinRT::Direct3D11::{
        CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
    };
    use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

    pub enum Acquire {
        /// A new frame was copied into the destination texture. `qpc_us`: when the system
        /// captured it (SystemRelativeTime, QPC-based), 0 if unknown.
        Frame { qpc_us: u64 },
        /// No new frame within the timeout.
        Timeout,
        /// The window's size no longer matches the pipeline: rebuild it.
        Resized,
    }

    pub struct WgcCapture {
        _item: GraphicsCaptureItem,
        pool: Direct3D11CaptureFramePool,
        session: GraphicsCaptureSession,
        frame_event: HANDLE,
        pool_size: SizeInt32,
        /// Client-area origin inside the captured texture (the texture covers the window's frame bounds).
        offset_x: u32,
        offset_y: u32,
        width: u32,
        height: u32,
    }

    pub fn is_supported() -> bool {
        GraphicsCaptureSession::IsSupported().unwrap_or(false)
    }

    impl WgcCapture {
        /// `client_rect` is LMU's client area in screen coordinates (physical pixels).
        pub fn new(device: &ID3D11Device, hwnd: HWND, client_rect: &RECT) -> Result<Self, String> {
            unsafe {
                // WinRT activation needs an apartment on this thread; S_FALSE / RPC_E_CHANGED_MODE are fine.
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

                let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
                    .map_err(|e| format!("WGC interop: {e}"))?;
                let item: GraphicsCaptureItem = interop
                    .CreateForWindow(hwnd)
                    .map_err(|e| format!("WGC CreateForWindow: {e}"))?;

                let dxgi_dev: IDXGIDevice = device.cast().map_err(|e| format!("WGC IDXGIDevice: {e}"))?;
                let rt_dev: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&dxgi_dev)
                    .and_then(|i| i.cast())
                    .map_err(|e| format!("WGC IDirect3DDevice: {e}"))?;

                let pool_size = item.Size().map_err(|e| format!("WGC item size: {e}"))?;
                let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
                    &rt_dev,
                    DirectXPixelFormat::B8G8R8A8UIntNormalized,
                    2,
                    pool_size,
                )
                .map_err(|e| format!("WGC frame pool: {e}"))?;

                let frame_event = CreateEventW(None, false, false, None)
                    .map_err(|e| format!("WGC CreateEventW: {e}"))?;
                // HANDLE is not Send; pass the raw value into the free-threaded callback.
                let evt_raw = frame_event.0 as isize;
                pool.FrameArrived(&TypedEventHandler::new(move |_, _| {
                    let _ = SetEvent(HANDLE(evt_raw as *mut c_void));
                    Ok(())
                }))
                .map_err(|e| format!("WGC FrameArrived: {e}"))?;

                let session = pool
                    .CreateCaptureSession(&item)
                    .map_err(|e| format!("WGC session: {e}"))?;
                // Optional properties (Windows 10 2004+ / Windows 11): ignore if unsupported.
                let _ = session.SetIsCursorCaptureEnabled(false);
                let _ = session.SetIsBorderRequired(false);
                // WGC throttles delivery to ~60 fps by default; 1 ms lets every LMU frame through
                // (Windows 11 24H2+; older builds keep the cap, see `min_interval_unlocked`).
                let min_interval_unlocked = session
                    .SetMinUpdateInterval(windows::Foundation::TimeSpan { Duration: 10_000 })
                    .is_ok();
                if !min_interval_unlocked {
                    eprintln!("[MDT-FX] WGC: MinUpdateInterval no disponible en esta versión de Windows (captura limitada a ~60 fps)");
                }

                // The capture covers the DWM frame bounds; locate the client area inside it.
                let mut frame = RECT::default();
                let (offset_x, offset_y) = if DwmGetWindowAttribute(
                    hwnd,
                    DWMWA_EXTENDED_FRAME_BOUNDS,
                    &mut frame as *mut RECT as *mut c_void,
                    std::mem::size_of::<RECT>() as u32,
                )
                .is_ok()
                {
                    (
                        (client_rect.left - frame.left).max(0) as u32,
                        (client_rect.top - frame.top).max(0) as u32,
                    )
                } else {
                    (0, 0)
                };

                session.StartCapture().map_err(|e| format!("WGC StartCapture: {e}"))?;

                Ok(Self {
                    _item: item,
                    pool,
                    session,
                    frame_event,
                    pool_size,
                    offset_x,
                    offset_y,
                    width: (client_rect.right - client_rect.left).max(16) as u32,
                    height: (client_rect.bottom - client_rect.top).max(16) as u32,
                })
            }
        }

        /// Waits up to `timeout_ms` for a frame and copies LMU's client area of the newest one into `dst`.
        /// `before_copy` runs right before the copy is enqueued (used to open the GPU timing frame).
        pub fn acquire(
            &self,
            ctx: &ID3D11DeviceContext,
            dst: &ID3D11Texture2D,
            timeout_ms: u32,
            before_copy: impl FnOnce(),
        ) -> Acquire {
            unsafe {
                if WaitForSingleObject(self.frame_event, timeout_ms) != WAIT_OBJECT_0 {
                    return Acquire::Timeout;
                }
                // Drain to the newest frame, returning older ones to the 2-buffer pool right away.
                let mut newest: Option<windows::Graphics::Capture::Direct3D11CaptureFrame> = None;
                while let Ok(f) = self.pool.TryGetNextFrame() {
                    if let Some(old) = newest.replace(f) {
                        let _ = old.Close();
                    }
                }
                let Some(frame) = newest else {
                    return Acquire::Timeout;
                };
                let Ok(content) = frame.ContentSize() else {
                    return Acquire::Timeout;
                };
                if content.Width != self.pool_size.Width || content.Height != self.pool_size.Height {
                    return Acquire::Resized;
                }
                let tex = frame
                    .Surface()
                    .and_then(|s| s.cast::<IDirect3DDxgiInterfaceAccess>())
                    .and_then(|a| a.GetInterface::<ID3D11Texture2D>());
                let Ok(tex) = tex else {
                    return Acquire::Timeout;
                };
                let right = (self.offset_x + self.width).min(content.Width.max(0) as u32);
                let bottom = (self.offset_y + self.height).min(content.Height.max(0) as u32);
                if right <= self.offset_x || bottom <= self.offset_y {
                    return Acquire::Resized;
                }
                let src_box = D3D11_BOX {
                    left: self.offset_x,
                    top: self.offset_y,
                    front: 0,
                    right,
                    bottom,
                    back: 1,
                };
                before_copy();
                ctx.CopySubresourceRegion(dst, 0, 0, 0, 0, &tex, 0, Some(&src_box));
                // SystemRelativeTime is QPC time in 100 ns units.
                let qpc_us = frame
                    .SystemRelativeTime()
                    .map(|t| (t.Duration.max(0) / 10) as u64)
                    .unwrap_or(0);
                let _ = frame.Close();
                Acquire::Frame { qpc_us }
            }
        }
    }

    impl Drop for WgcCapture {
        fn drop(&mut self) {
            let _ = self.session.Close();
            let _ = self.pool.Close();
            unsafe {
                let _ = CloseHandle(self.frame_event);
            }
        }
    }
}
