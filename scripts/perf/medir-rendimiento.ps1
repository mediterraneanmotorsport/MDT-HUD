# MDT-HUD - medicion de rendimiento mientras juegas.
#
# Cada segundo apunta cuanta CPU y GPU usan LMU y cada parte de MDT-HUD (app, ventanas
# WebView2, worker de generacion de fotogramas, voz Qwen3, MDT IA, Whisper/Piper).
# Si encuentra PresentMon (viene con RivaTuner), graba tambien cada fotograma de LMU
# y al terminar calcula los FPS y el 1% low de cada segundo junto a esos consumos.
#
# Uso: doble clic en medir-rendimiento.cmd (pide permisos de administrador para PresentMon).
#      Pulsa Q para terminar. Los resultados van a Documentos\MDT-medicion.

param(
    [int]$Seconds = 0,
    [string]$OutDir = (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'MDT-medicion'),
    [switch]$NoPresentMon,
    # Re-analyse a session already recorded, e.g. -Reanalizar 2026-12-13_18-29-32 (no new measurement).
    [string]$Reanalizar = ''
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'
if ($Reanalizar) { $stamp = $Reanalizar }
$csvPath = Join-Path $OutDir "procesos_$stamp.csv"
$pmPath = Join-Path $OutDir "fotogramas_$stamp.csv"
$sumPath = Join-Path $OutDir "resumen_$stamp.txt"
$cores = [Environment]::ProcessorCount
$groups = @('LMU', 'MDT', 'WebView', 'FG', 'Voz', 'IA', 'STT')
$inv = [Globalization.CultureInfo]::InvariantCulture

if ($Reanalizar) {
    $pmProc = $true
    $pmStartQpc = 0.0
    $pmLog = Join-Path $OutDir "presentmon_$stamp.log"
} else {
# ---------------------------------------------------------------- PresentMon
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
$pmExe = $null
if (-not $NoPresentMon) {
    $cands = @(
        "${env:ProgramFiles(x86)}\RivaTuner Statistics Server\Plugins\Client\PresentMonDataProvider\PresentMon-1.10.0-x64.exe",
        "$PSScriptRoot\PresentMon-1.10.0-x64.exe"
    )
    foreach ($c in $cands) { if (Test-Path $c) { $pmExe = $c; break } }
}
$pmProc = $null
# Own session name per run: a run closed with the window's X (no Q) leaves its trace session
# behind, and reusing the name made the next PresentMon stop it and quit without recording.
$pmSession = "MDTMedicion_$stamp" 
if ($pmExe -and $isAdmin) {
    # Start-Process (PS 5.1) joins the arguments with spaces without quoting them: anything with
    # a space ("Le Mans Ultimate.exe") has to carry its own quotes or PresentMon gets "-process_name Le".
    # LMU (source frames) + lm-overlay.exe (the MDT-FX window / FG worker: what is actually on screen).
    $pmArgs = "-process_name `"Le Mans Ultimate.exe`" -process_name lm-overlay.exe -output_file `"$pmPath`" -qpc_time_s " +
        "-no_top -session_name $pmSession -stop_existing_session"
    $pmLog = Join-Path $OutDir "presentmon_$stamp.log"
    $pmStartQpc = [Diagnostics.Stopwatch]::GetTimestamp() / [Diagnostics.Stopwatch]::Frequency
    $pmProc = Start-Process -FilePath $pmExe -ArgumentList $pmArgs -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $pmLog -RedirectStandardError "$pmLog.err"
    Start-Sleep -Seconds 2
    if ($pmProc.HasExited) {
        $why = ((Get-Content $pmLog, "$pmLog.err" -ErrorAction SilentlyContinue) -join ' ').Trim()
        Write-Host "PresentMon se ha cerrado al arrancar (codigo $($pmProc.ExitCode)): $why" -ForegroundColor Red
        Write-Host 'Sigo midiendo solo CPU y GPU.' -ForegroundColor Yellow
        $pmFailed = "PresentMon se cerro al arrancar (codigo $($pmProc.ExitCode)): $why"
        $pmProc = $null
    } else {
        Write-Host "PresentMon grabando los fotogramas de LMU -> $pmPath" -ForegroundColor Green
    }
} elseif ($pmExe) {
    Write-Host 'PresentMon necesita administrador: sin FPS ni 1% low (usa medir-rendimiento.cmd).' -ForegroundColor Yellow
} else {
    Write-Host 'No se encontro PresentMon: solo se mediran CPU y GPU.' -ForegroundColor Yellow
}

# ---------------------------------------------------------------- clasificacion de procesos
$groupOf = @{}   # pid -> grupo ('' = no interesa)
function Update-Classes {
    $all = @{}
    foreach ($p in Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine) {
        $all[[int]$p.ProcessId] = $p
    }
    foreach ($id in $all.Keys) {
        if ($groupOf.ContainsKey($id)) { continue }
        $p = $all[$id]
        $name = "$($p.Name)".ToLower()
        $cmd = "$($p.CommandLine)".ToLower()
        $g = ''
        if ($name -like 'le mans ultimate*') { $g = 'LMU' }
        elseif ($name -eq 'lm-overlay.exe') { if ($cmd -like '*--mdt-fg-worker*') { $g = 'FG' } else { $g = 'MDT' } }
        elseif ($cmd -like '*qwen3*') { $g = 'Voz' }
        elseif ($name -like 'llama*' -or $cmd -like '*mdt-ia*') { $g = 'IA' }
        elseif ($name -like '*whisper*' -or $name -like '*piper*' -or $cmd -like '*whisper*' -or $cmd -like '*piper*') { $g = 'STT' }
        elseif ($name -eq 'msedgewebview2.exe') {
            # Solo las WebView2 de MDT-HUD: algun antecesor es lm-overlay.exe.
            $cur = $p
            for ($i = 0; $i -lt 8 -and $cur; $i++) {
                $par = $all[[int]$cur.ParentProcessId]
                if (-not $par) { break }
                if ("$($par.Name)".ToLower() -eq 'lm-overlay.exe') { $g = 'WebView'; break }
                $cur = $par
            }
        }
        $groupOf[$id] = $g
    }
}

# ---------------------------------------------------------------- bucle de medida
$lastCpu = @{}   # pid -> TotalProcessorTime en segundos
$swFreq = [Diagnostics.Stopwatch]::Frequency
$header = 'Hora,T_qpc,' + (($groups | ForEach-Object { "${_}_CPU,${_}_GPU" }) -join ',') + ',GPU_total'
Set-Content -Path $csvPath -Value $header -Encoding UTF8
Update-Classes
$lastScan = Get-Date
$lastT = [Diagnostics.Stopwatch]::GetTimestamp() / $swFreq
$start = Get-Date
$sessionStart = $start
Write-Host "Midiendo. Juega normalmente y pulsa Q para terminar. Datos -> $csvPath" -ForegroundColor Cyan
Write-Host 'Pulsa 1-9 en esta ventana para dejar una marca (por ejemplo, 1 al minimizar, 2 al pulsar F10).' -ForegroundColor Cyan
$marks = New-Object System.Collections.Generic.List[string]

try {
    while ($true) {
        # Get-Counter tarda ~1 s (necesita dos muestras): marca el ritmo del bucle.
        $gpu = @{}
        $gpuTotal = 0.0
        try {
            $samples = (Get-Counter -Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples
        } catch { $samples = @() }
        foreach ($s in $samples) {
            if ($s.InstanceName -match 'pid_(\d+)_.*engtype_(3d|compute)') {
                $id = [int]$Matches[1]
                $gpu[$id] = $gpu[$id] + $s.CookedValue
                if ($Matches[2] -eq '3d') { $gpuTotal += $s.CookedValue }
            }
        }

        $now = [Diagnostics.Stopwatch]::GetTimestamp() / $swFreq
        $dt = [Math]::Max(0.2, $now - $lastT)
        $lastT = $now
        if (((Get-Date) - $lastScan).TotalSeconds -ge 5) { Update-Classes; $lastScan = Get-Date }

        $cpuG = @{}; $gpuG = @{}
        foreach ($g in $groups) { $cpuG[$g] = 0.0; $gpuG[$g] = 0.0 }
        foreach ($p in Get-Process) {
            $g = $groupOf[$p.Id]
            if (-not $g) { continue }
            try { $t = $p.TotalProcessorTime.TotalSeconds } catch { continue }
            if ($lastCpu.ContainsKey($p.Id)) {
                $cpuG[$g] += [Math]::Max(0, ($t - $lastCpu[$p.Id]) / $dt / $cores * 100)
            }
            $lastCpu[$p.Id] = $t
            $gpuG[$g] += $gpu[$p.Id]
        }

        # CSV with a decimal point whatever the Windows language (es-ES would write commas).
        $vals = foreach ($g in $groups) { [string]::Format($inv, '{0:F1},{1:F1}', $cpuG[$g], $gpuG[$g]) }
        $line = [string]::Format($inv, '{0},{1:F3},{2},{3:F1}', (Get-Date -Format 'HH:mm:ss'), $now, ($vals -join ','), $gpuTotal)
        Add-Content -Path $csvPath -Value $line -Encoding UTF8
        Write-Host ('{0}  LMU gpu {1,5:F1}%  |  MDT cpu {2,4:F1}% gpu {3,4:F1}%  |  WebView cpu {4,4:F1}% gpu {5,4:F1}%  |  Voz gpu {6,5:F1}%  |  FG gpu {7,4:F1}%' -f `
            (Get-Date -Format 'HH:mm:ss'), $gpuG['LMU'], $cpuG['MDT'], $gpuG['MDT'], $cpuG['WebView'], $gpuG['WebView'], $gpuG['Voz'], $gpuG['FG'])

        if ($Seconds -gt 0 -and ((Get-Date) - $start).TotalSeconds -ge $Seconds) { break }
        $keyReady = $false
        try { $keyReady = [Console]::KeyAvailable } catch { }   # no console (redirected): only -Seconds stops it
        if ($keyReady) {
            $k = [Console]::ReadKey($true)
            if ($k.Key -eq 'Q') { break }
            if ($k.KeyChar -ge '1' -and $k.KeyChar -le '9') {
                $secs = [int]((Get-Date) - $start).TotalSeconds
                $marks.Add(('Marca {0} a los {1} s ({2})' -f $k.KeyChar, $secs, (Get-Date -Format 'HH:mm:ss')))
                Write-Host ('  >> Marca {0} guardada a los {1} s' -f $k.KeyChar, $secs) -ForegroundColor Magenta
            }
        }
    }
} finally {
    if ($pmProc) {
        & $pmExe -terminate_existing -session_name $pmSession | Out-Null
        $pmProc.WaitForExit(8000) | Out-Null
        if (-not $pmProc.HasExited) { Stop-Process -Id $pmProc.Id -Force }
    }
}

}  # end of the measurement (skipped with -Reanalizar)

# ---------------------------------------------------------------- resumen
$rows = Import-Csv -Path $csvPath
function Num($v) { [double]::Parse("$v", $inv) }
$out = New-Object System.Collections.Generic.List[string]
$out.Add("MDT-HUD - medicion del $stamp  ($($rows.Count) segundos)")
if ($marks -and $marks.Count -gt 0) { foreach ($m in $marks) { $out.Add("  $m") } }
$out.Add('')
$out.Add('Consumo medio / maximo por parte (CPU en % del total del procesador, GPU en % del motor 3D+compute):')
foreach ($g in $groups) {
    $c = $rows | ForEach-Object { Num $_."${g}_CPU" }
    $u = $rows | ForEach-Object { Num $_."${g}_GPU" }
    $cm = ($c | Measure-Object -Average -Maximum); $um = ($u | Measure-Object -Average -Maximum)
    $out.Add(('  {0,-8} CPU media {1,5:F1}%  max {2,5:F1}%   GPU media {3,5:F1}%  max {4,5:F1}%' -f $g, $cm.Average, $cm.Maximum, $um.Average, $um.Maximum))
}

if ($pmProc -and -not (Test-Path $pmPath)) {
    $why = ((Get-Content $pmLog, "$pmLog.err" -ErrorAction SilentlyContinue) -join ' ').Trim()
    $out.Add('')
    $out.Add("PresentMon no dejo archivo de fotogramas. Lo que dijo: $why")
}
if ($pmProc -and (Test-Path $pmPath)) {
    # Fotogramas de LMU: tiempo QPC en segundos + ms entre presentaciones.
    $reader = [IO.File]::OpenText($pmPath)
    $cols = $reader.ReadLine().Split(',')
    # QPCTime (with -qpc_time_s) shares the clock of T_qpc; TimeInSeconds counts from the capture start.
    $tOffset = 0.0
    # Column names change case between PresentMon versions (msBetweenPresents / MsBetweenPresents).
    function Find-Col($name) {
        for ($i = 0; $i -lt $cols.Length; $i++) { if ($cols[$i].Trim([char]0xFEFF) -ieq $name) { return $i } }
        return -1
    }
    $iT = Find-Col 'QPCTime'
    if ($iT -lt 0) { $iT = Find-Col 'TimeInSeconds'; $tOffset = $pmStartQpc }
    $iMs = Find-Col 'MsBetweenPresents'
    $iMode = Find-Col 'PresentMode'
    $iApp = Find-Col 'Application'
    $iPid = Find-Col 'ProcessID'
    $modes = @{}
    $mdtFrames = @{}   # "lm-overlay.exe pid N" -> list of ms, for the FX window / FG worker
    $frames = New-Object System.Collections.Generic.List[double[]]
    while ($null -ne ($l = $reader.ReadLine())) {
        $f = $l.Split(',')
        if ($iT -lt 0 -or $iMs -lt 0 -or $f.Length -le [Math]::Max($iT, $iMs)) { continue }
        if ($iApp -ge 0 -and $f[$iApp] -ieq 'lm-overlay.exe') {
            $msv = 0.0
            if ([double]::TryParse($f[$iMs], [Globalization.NumberStyles]::Float, $inv, [ref]$msv) -and $msv -gt 0) {
                $key = "MDT-HUD (pid $($f[$iPid])) $($f[$iMode])"
                if (-not $mdtFrames.ContainsKey($key)) { $mdtFrames[$key] = New-Object System.Collections.Generic.List[double] }
                $mdtFrames[$key].Add($msv)
            }
            continue
        }
        if ($iMode -ge 0 -and $f.Length -gt $iMode) { $modes[$f[$iMode]] = 1 + [int]$modes[$f[$iMode]] }
        $t = 0.0; $ms = 0.0
        if ([double]::TryParse($f[$iT], [Globalization.NumberStyles]::Float, $inv, [ref]$t) -and
            [double]::TryParse($f[$iMs], [Globalization.NumberStyles]::Float, $inv, [ref]$ms) -and $ms -gt 0) {
            $frames.Add([double[]]@(($t + $tOffset), $ms))
        }
    }
    $reader.Close()

    function Low1([double[]]$ms) {
        if ($ms.Count -lt 5) { return $null }
        $s = $ms | Sort-Object
        $idx = [Math]::Min($s.Count - 1, [int][Math]::Floor($s.Count * 0.99))
        return 1000.0 / $s[$idx]
    }

    $out.Add('')
    if ($frames.Count -eq 0) {
        $out.Add('PresentMon no grabo fotogramas de LMU (el juego no estaba abierto o no es "Le Mans Ultimate.exe").')
    } else {
        $allMs = [double[]]($frames | ForEach-Object { $_[1] })
        $avg = 1000.0 / (($allMs | Measure-Object -Average).Average)
        $out.Add(('LMU en toda la medicion: {0:F1} FPS de media, 1% low {1:F1} FPS ({2} fotogramas)' -f $avg, (Low1 $allMs), $frames.Count))
        # Independent Flip = LMU goes straight to the screen; Composed = Windows composites it (overlays can force this).
        foreach ($m in ($modes.Keys | Sort-Object { -$modes[$_] })) {
            $out.Add(('  Modo de presentacion "{0}": {1:F1}% de los fotogramas' -f $m, (100.0 * $modes[$m] / $frames.Count)))
        }

        # Une cada segundo medido con los fotogramas de ese segundo.
        $fi = 0; $prevT = $null
        $tagged = @()
        foreach ($r in $rows) {
            $t = Num $r.T_qpc
            if ($null -eq $prevT) { $prevT = $t; continue }
            $ms = New-Object System.Collections.Generic.List[double]
            while ($fi -lt $frames.Count -and $frames[$fi][0] -le $t) {
                if ($frames[$fi][0] -gt $prevT) { $ms.Add($frames[$fi][1]) }
                $fi++
            }
            $prevT = $t
            if ($ms.Count -gt 0) { $tagged += [pscustomobject]@{ Row = $r; Ms = $ms.ToArray() } }
        }

        function Compare-Split($label, $cond) {
            $a = @($tagged | Where-Object { & $cond $_.Row })
            $b = @($tagged | Where-Object { -not (& $cond $_.Row) })
            foreach ($pair in @(@("si", $a), @("no", $b))) {
                $set = $pair[1]
                if ($set.Count -eq 0) { $out.Add(('  {0} ({1}): sin datos' -f $label, $pair[0])); continue }
                $ms = [double[]]($set | ForEach-Object { $_.Ms } | ForEach-Object { $_ })
                $fps = 1000.0 / (($ms | Measure-Object -Average).Average)
                $out.Add(('  {0} ({1}, {2} s): {3:F1} FPS, 1% low {4:F1}' -f $label, $pair[0], $set.Count, $fps, (Low1 $ms)))
            }
        }
        if ($mdtFrames.Count -gt 0) {
            $out.Add('')
            $out.Add('Ventana del FX de MDT-HUD (lo que ves en pantalla cuando el FX esta encendido):')
            foreach ($k in ($mdtFrames.Keys | Sort-Object { -$mdtFrames[$_].Count })) {
                $ms = $mdtFrames[$k].ToArray()
                if ($ms.Count -lt 50) { continue }
                $fpsK = 1000.0 / (($ms | Measure-Object -Average).Average)
                $out.Add(('  {0}: {1:F1} FPS, 1% low {2:F1} ({3} fotogramas)' -f $k, $fpsK, (Low1 $ms), $ms.Count))
            }
        }
        $out.Add('')
        $out.Add('1% low de LMU segun lo que hacia MDT-HUD en ese segundo:')
        Compare-Split 'Voz Qwen3 generando (GPU > 5%)' { param($r) (Num $r.Voz_GPU) -gt 5 }
        Compare-Split 'MDT IA pensando (CPU > 3%)' { param($r) (Num $r.IA_CPU) -gt 3 }
        Compare-Split 'Ventanas WebView2 con GPU > 3%' { param($r) (Num $r.WebView_GPU) -gt 3 }
        Compare-Split 'Worker FG activo (GPU > 3%)' { param($r) (Num $r.FG_GPU) -gt 3 }
    }
}

# Per-stage GPU timing of MDT-FX (only when MDT-HUD was opened with abrir-mdt-con-tiempos.cmd).
$timingCsv = Join-Path $env:LOCALAPPDATA 'MDT-HUD\mdt-fx-timing.csv'
try {
if ((Test-Path $timingCsv) -and -not $Reanalizar -and (Get-Item $timingCsv).LastWriteTime -gt $sessionStart) {
    # MDT-HUD keeps the file open for appending: read it sharing write access, or Windows refuses.
    $fs = New-Object IO.FileStream($timingCsv, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    $sr = New-Object IO.StreamReader($fs)
    $lines = $sr.ReadToEnd().Split([char]10) | ForEach-Object { $_.TrimEnd([char]13) }
    $sr.Close()
    $h = -1
    for ($i = $lines.Length - 1; $i -ge 0; $i--) { if ($lines[$i].StartsWith('kind,')) { $h = $i; break } }
    if ($h -ge 0) {
        $tc = $lines[$h].Split(',')
        $cols2 = @('gpu_capture_ms', 'gpu_fx_ms', 'gpu_present_ms', 'gpu_total_ms', 'capture_latency_ms', 'cpu_present_ms', 'acquire_wait_ms')
        $vals2 = @{}
        foreach ($c in $cols2) { $vals2[$c] = New-Object System.Collections.Generic.List[double] }
        for ($i = $h + 1; $i -lt $lines.Length; $i++) {
            $f = $lines[$i].Split(',')
            foreach ($c in $cols2) {
                $j = [Array]::IndexOf($tc, $c)
                $v = 0.0
                if ($j -ge 0 -and $j -lt $f.Length -and [double]::TryParse($f[$j], [Globalization.NumberStyles]::Float, $inv, [ref]$v)) { $vals2[$c].Add($v) }
            }
        }
        $iB = [Array]::IndexOf($tc, 'backend')
        $backends = @{}
        if ($iB -ge 0) {
            for ($i = $h + 1; $i -lt $lines.Length; $i++) {
                $f = $lines[$i].Split(',')
                if ($f.Length -gt $iB -and $f[0] -eq 'cpu' -and $f[$iB]) { $backends[$f[$iB]] = 1 + [int]$backends[$f[$iB]] }
            }
        }
        $out.Add('')
        $out.Add("Captura del FX: $(($backends.Keys | ForEach-Object { if ($_ -eq 'wgc') { 'WGC' } elseif ($_ -eq 'dupl') { 'DXGI Desktop Duplication' } else { $_ } }) -join ' + ')")
        $out.Add('Tiempos del FX por tramo (ms por fotograma; media / peor 1%):')
        foreach ($c in $cols2) {
            $a = $vals2[$c].ToArray()
            if ($a.Count -eq 0) { continue }
            $sorted = $a | Sort-Object
            $p99 = $sorted[[Math]::Min($sorted.Count - 1, [int][Math]::Floor($sorted.Count * 0.99))]
            $out.Add(('  {0,-20} {1,7:F2} / {2,7:F2}   ({3} muestras)' -f $c, ($a | Measure-Object -Average).Average, $p99, $a.Count))
        }
    }
}

} catch {
    # The summary must be written even if the timing file cannot be read.
    $out.Add('')
    $out.Add("No se pudieron leer los tiempos del FX: $($_.Exception.Message)")
}

if ($pmFailed) {
    $out.Add('')
    $out.Add("Sin FPS: $pmFailed")
}

$out.Add('')
$out.Add("Datos por segundo: $csvPath")
if ($pmProc) { $out.Add("Fotogramas de LMU: $pmPath") }
Set-Content -Path $sumPath -Value $out -Encoding UTF8
Write-Host ''
$out | ForEach-Object { Write-Host $_ }
Write-Host ''
Write-Host "Resumen guardado en $sumPath" -ForegroundColor Green
