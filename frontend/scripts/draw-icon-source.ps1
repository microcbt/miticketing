$ErrorActionPreference = 'Stop'
# Draws the MiTicketing icon source artwork (gold ticket, dark-green panel, ripple rings).
# Colours match the original brand palette. Run generate-icons.ps1 afterwards for PWA sizes.
Add-Type -AssemblyName System.Drawing
$assetRoot = Join-Path $PSScriptRoot '../public'
$w = 1020; $h = 714
$background = [System.Drawing.ColorTranslator]::FromHtml('#181818')
$gold = [System.Drawing.ColorTranslator]::FromHtml('#F4CD62')
$green = [System.Drawing.ColorTranslator]::FromHtml('#123E33')

function New-RoundedRect([float]$x, [float]$y, [float]$rw, [float]$rh, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $rw - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $rw - $d, $y + $rh - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $rh - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

$bitmap = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bitmap)
try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear($background)
    $g.TranslateTransform($w / 2, $h / 2)
    $g.RotateTransform(-8)

    # Ticket body with side notches.
    $tw = 760; $th = 500
    $ticket = New-RoundedRect (-$tw / 2) (-$th / 2) $tw $th 56
    $goldBrush = New-Object System.Drawing.SolidBrush($gold)
    $g.FillPath($goldBrush, $ticket)
    $bgBrush = New-Object System.Drawing.SolidBrush($background)
    $notch = 64
    $g.FillEllipse($bgBrush, (-$tw / 2) - $notch, -$notch, $notch * 2, $notch * 2)
    $g.FillEllipse($bgBrush, ($tw / 2) - $notch, -$notch, $notch * 2, $notch * 2)

    # Dark-green panel.
    $ps = 380
    $panel = New-RoundedRect (-$ps / 2) (-$ps / 2) $ps $ps 64
    $greenBrush = New-Object System.Drawing.SolidBrush($green)
    $g.FillPath($greenBrush, $panel)

    # A drop with two ripple rings, centred in the panel.
    $cx = 0; $cy = 0
    $pen = New-Object System.Drawing.Pen($gold, 28)
    foreach ($r in @(82, 142)) {
        $g.DrawEllipse($pen, $cx - $r, $cy - $r, $r * 2, $r * 2)
    }
    $dot = 36
    $g.FillEllipse($goldBrush, $cx - $dot, $cy - $dot, $dot * 2, $dot * 2)

    $bitmap.Save((Join-Path $assetRoot 'miticketing-icon-source.png'), [System.Drawing.Imaging.ImageFormat]::Png)
} finally { $g.Dispose(); $bitmap.Dispose() }
