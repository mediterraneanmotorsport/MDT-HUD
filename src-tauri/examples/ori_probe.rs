//! Checks the convention of `TelemInfo::ori` with live data: which of M * v_local (rows of `ori`
//! map local -> world) or M^T * v_local matches the world displacement of the player's car.
//! Drive on track while it runs. `cargo run --example ori_probe`

use lm_overlay_lib::lmu::layout::{self, read_at, TelemInfo};
use lm_overlay_lib::lmu::shm::LmuSharedMemory;

fn player(buf: &[u8]) -> Option<TelemInfo> {
    let active: u8 = read_at(buf, layout::OFF_TELEMETRY_ACTIVE_VEHICLES);
    let idx: u8 = read_at(buf, layout::OFF_TELEMETRY_PLAYER_IDX);
    let has: u8 = read_at(buf, layout::OFF_TELEMETRY_PLAYER_HAS_VEHICLE);
    if has == 0 || idx >= active {
        return None;
    }
    Some(read_at(buf, layout::OFF_TELEMETRY_INFO + idx as usize * std::mem::size_of::<TelemInfo>()))
}

fn main() {
    let mem = LmuSharedMemory::open().expect("LMU not running");
    let mut buf = vec![0u8; layout::TOTAL_SIZE];
    let (mut rows_ok, mut cols_ok, mut n) = (0.0f64, 0.0f64, 0u32);
    let mut prev: Option<([f64; 3], std::time::Instant)> = None;
    let t0 = std::time::Instant::now();
    while t0.elapsed().as_secs_f64() < 20.0 {
        mem.wait_for_frame(200);
        mem.copy_into(&mut buf);
        let Some(t) = player(&buf) else { continue };
        let pos = [t.pos.x, t.pos.y, t.pos.z];
        let now = std::time::Instant::now();
        if let Some((pp, pt)) = prev {
            let dt = now.duration_since(pt).as_secs_f64();
            let (dx, dz) = (pos[0] - pp[0], pos[2] - pp[2]);
            let moved = (dx * dx + dz * dz).sqrt();
            if dt > 0.05 && moved > 1.0 {
                let o = t.ori;
                let v = t.local_vel;
                // rows: world = M * local
                let (rx, rz) = (o[0].x * v.x + o[0].y * v.y + o[0].z * v.z, o[2].x * v.x + o[2].y * v.y + o[2].z * v.z);
                // columns: world = M^T * local
                let (cx, cz) = (o[0].x * v.x + o[1].x * v.y + o[2].x * v.z, o[0].z * v.x + o[1].z * v.y + o[2].z * v.z);
                let cosang = |ax: f64, az: f64| (ax * dx + az * dz) / ((ax * ax + az * az).sqrt() * moved + 1e-9);
                rows_ok += cosang(rx, rz);
                cols_ok += cosang(cx, cz);
                n += 1;
                if n % 10 == 1 {
                    println!(
                        "mov=({dx:+.1},{dz:+.1}) filas·v=({rx:+.1},{rz:+.1}) columnas·v=({cx:+.1},{cz:+.1}) yaw_actual={:+.2} yaw_columna={:+.2}",
                        o[2].x.atan2(o[2].z),
                        o[0].z.atan2(o[2].z)
                    );
                }
                prev = Some((pos, now));
            }
        } else {
            prev = Some((pos, now));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    if n == 0 {
        println!("Sin movimiento: hay que estar rodando en pista mientras corre la sonda.");
        return;
    }
    println!(
        "muestras {n}: coseno medio con el movimiento real -> filas (M*v) {:.3} | columnas (M^T*v) {:.3}  (1 = coincide)",
        rows_ok / n as f64,
        cols_ok / n as f64
    );
}
