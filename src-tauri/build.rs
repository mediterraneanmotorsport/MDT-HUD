use std::path::{Path, PathBuf};

fn main() {
    #[cfg(target_os = "windows")]
    {
        println!("cargo:rerun-if-changed=cpp/amf_frc_bridge.cpp");
        println!("cargo:rerun-if-changed=cpp/veyra_dx12_bridge.cpp");
        cc::Build::new()
            .cpp(true)
            .file("cpp/amf_frc_bridge.cpp")
            .file("cpp/veyra_dx12_bridge.cpp")
            .include("vendor/amf/include")
            .include("vendor/ffx/api/include")
            .include("vendor/ffx/framegeneration/include")
            .include("vendor/ffx/upscalers/include")
            .include("vendor/xess/include")
            // MSBuild defines _WINDOWS, cc does not: without it ffx_api_loader.h compiles
            // ffxLoadFunctions() empty, every FidelityFX DX12 entry point stays null and the
            // frame generation falls back to "FFX Piramidal" although the DLLs load (2026-12-06).
            .define("_WINDOWS", None)
            .flag_if_supported("/std:c++17")
            .flag_if_supported("/EHsc")
            .warnings(false)
            .compile("mdt_veyra_fg_bridge");
        println!("cargo:rustc-link-lib=d3d12");
        println!("cargo:rustc-link-lib=dxgi");

        agility_sdk();
        nvnr_host_dll();
    }
    compile_shaders();
    tauri_build::build()
}

/// `nvngx.dll_mdtnr.dll`: our DLSS 5 NR host for NVIDIA (cpp/nvnr_host.cpp). It must be its own DLL
/// with "nvngx.dll" in its name because NVIDIA's NR snippet only answers callers named like that.
/// Built with the same MSVC cc uses; written to src-tauri/NvNr (bundled) and next to the dev exe.
#[cfg(target_os = "windows")]
fn nvnr_host_dll() {
    println!("cargo:rerun-if-changed=cpp/nvnr_host.cpp");
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let compiler = cc::Build::new().cpp(true).get_compiler();
    let dll = out_dir.join("nvngx.dll_mdtnr.dll");
    let obj = out_dir.join("nvnr_host.obj");
    let status = compiler
        .to_command()
        .args(["/nologo", "/LD", "/O2", "/EHa", "/MT", "/std:c++17", "/W3"])
        .arg(format!("/Fo{}", obj.display()))
        .arg(format!("/Fe{}", dll.display()))
        .arg("cpp/nvnr_host.cpp")
        .args(["/link", "d3d11.lib", "d3d12.lib", "dxgi.lib", "d3dcompiler.lib"])
        .status();
    match status {
        Ok(s) if s.success() && dll.is_file() => {}
        other => {
            println!("cargo:warning=nvngx.dll_mdtnr.dll no se compiló ({other:?}): DLSS 5 en NVIDIA no estará disponible");
            return;
        }
    }
    let _ = std::fs::create_dir_all("NvNr");
    let _ = std::fs::copy(&dll, "NvNr/nvngx.dll_mdtnr.dll");
    let profile = std::env::var("PROFILE").unwrap_or_default();
    if let Some(profile_dir) = out_dir
        .ancestors()
        .find(|p| p.file_name().is_some_and(|n| n == profile.as_str()) && p.parent().is_some_and(|q| q.join(&profile).is_dir()))
    {
        let dst = profile_dir.join("NvNr");
        let _ = std::fs::create_dir_all(&dst);
        let _ = std::fs::copy(&dll, dst.join("nvngx.dll_mdtnr.dll"));
    }
}

/// DirectX 12 Agility SDK (scripts/fetch-agility.ps1). Copies the runtime next to the dev exe;
/// src/agility.rs loads it through an independent device factory (no global exports, so other
/// D3D12 users in the process keep the OS runtime).
#[cfg(target_os = "windows")]
fn agility_sdk() {
    let core = Path::new("vendor/agility/bin/x64/D3D12Core.dll");
    println!("cargo:rerun-if-changed=vendor/agility/bin/x64/D3D12Core.dll");
    println!("cargo:rerun-if-changed=vendor/agility/VERSION");
    if !core.is_file() {
        println!("cargo:warning=Agility SDK no encontrado (ejecuta scripts\\fetch-agility.ps1): se usa el runtime D3D12 del sistema");
        return;
    }
    // Dev runs: put the runtime next to target/<profile>/lm-overlay.exe.
    // Installer: tauri.conf.json bundles src-tauri/D3D12/D3D12Core.dll.
    // OUT_DIR depth differs between cargo layouts, so look for the <profile> folder by name.
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let profile = std::env::var("PROFILE").unwrap_or_default();
    let profile_dir = out_dir
        .ancestors()
        .find(|p| p.file_name().is_some_and(|n| n == profile.as_str()) && p.parent().is_some_and(|q| q.join(&profile).is_dir()));
    if let Some(profile_dir) = profile_dir {
        let dst = profile_dir.join("D3D12");
        let _ = std::fs::create_dir_all(&dst);
        let _ = std::fs::copy(core, dst.join("D3D12Core.dll"));
        if std::env::var("PROFILE").as_deref() == Ok("debug") {
            let layers = Path::new("vendor/agility/bin/x64/d3d12SDKLayers.dll");
            let _ = std::fs::copy(layers, dst.join("d3d12SDKLayers.dll"));
        }
    }
}

/// Compiles `shaders/*.hlsl` with the vendored DXC into `OUT_DIR` and generates `shaders.rs`
/// with one `pub const <NAME>: Option<&[u8]>` per shader (`None` when DXC is not installed).
/// The first line of each shader must be `// dxc: <args>`, e.g. `// dxc: -T cs_6_10 -E main`.
fn compile_shaders() {
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let dxc = Path::new("vendor/dxc/bin/x64/dxc.exe");
    println!("cargo:rerun-if-changed=shaders");
    println!("cargo:rerun-if-changed=vendor/dxc/VERSION");

    let mut entries: Vec<PathBuf> = std::fs::read_dir("shaders")
        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "hlsl")).collect())
        .unwrap_or_default();
    entries.sort();

    let mut gen = String::from("// @generated by build.rs from src-tauri/shaders\n");
    if !dxc.is_file() && !entries.is_empty() {
        println!("cargo:warning=DXC no encontrado (ejecuta scripts\\fetch-agility.ps1): shaders SM 6.x sin compilar");
    }
    for src in entries {
        println!("cargo:rerun-if-changed={}", src.display());
        let stem = src.file_stem().unwrap().to_string_lossy().to_string();
        let konst = stem.to_ascii_uppercase().replace(|c: char| !c.is_ascii_alphanumeric(), "_");
        if !dxc.is_file() {
            gen.push_str(&format!("pub const {konst}: Option<&[u8]> = None;\n"));
            continue;
        }
        let text = std::fs::read_to_string(&src).unwrap_or_default();
        let args: Vec<String> = text
            .lines()
            .next()
            .and_then(|l| l.trim().strip_prefix("// dxc:"))
            .map(|a| a.split_whitespace().map(str::to_string).collect())
            .unwrap_or_else(|| panic!("{}: falta la primera línea `// dxc: <args>`", src.display()));
        let cso = out_dir.join(format!("{stem}.cso"));
        let out = std::process::Command::new(dxc)
            .args(&args)
            .args(["-Qstrip_debug", "-Fo"])
            .arg(&cso)
            .arg(&src)
            .output()
            .unwrap_or_else(|e| panic!("no se pudo ejecutar dxc.exe: {e}"));
        if !out.status.success() {
            panic!(
                "dxc falló en {}:\n{}{}",
                src.display(),
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
        }
        gen.push_str(&format!(
            "pub const {konst}: Option<&[u8]> = Some(include_bytes!({:?}));\n",
            cso.display().to_string()
        ));
    }
    std::fs::write(out_dir.join("shaders.rs"), gen).unwrap();
}
