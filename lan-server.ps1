# lan-server.ps1 - 零安装 Windows 局域网静态服务器（无需管理员权限，无需 Python/Node）
param(
    [int]$Port = 8765
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

$MimeTypes = @{
    ".html" = "text/html; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".js"   = "application/javascript; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".png"  = "image/png"
    ".svg"  = "image/svg+xml"
    ".ico"  = "image/x-icon"
}

$LocalIPs = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
    Where-Object { $_.AddressFamily -eq 'InterNetwork' -and -not $_.IPAddressToString.StartsWith('127.') } |
    Select-Object -ExpandProperty IPAddressToString

$Listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $Port)
$Listener.Start()

Write-Host "========================================================" -ForegroundColor Cyan
Write-Host " 海外酒店多平台比价工具 - 局域网访问服务已启动" -ForegroundColor Green
Write-Host "========================================================" -ForegroundColor Cyan
Write-Host " 电脑访问: http://localhost:$Port/"
foreach ($ip in $LocalIPs) {
    Write-Host " iPhone 同 Wi-Fi 访问: http://${ip}:$Port/" -ForegroundColor Yellow
}
Write-Host ""
Write-Host " 提示: 在 iPhone Safari 打开上方网址，点击「分享 -> 添加到主屏幕」即可像 App 一样使用。"
Write-Host " 按 Ctrl+C 或关闭本窗口即可停止服务。"
Write-Host "========================================================" -ForegroundColor Cyan

try {
    while ($true) {
        $Client = $Listener.AcceptTcpClient()
        try {
            $Stream = $Client.GetStream()
            $Stream.ReadTimeout = 3000
            $Reader = New-Object System.IO.StreamReader($Stream, [System.Text.Encoding]::UTF8, $false, 1024, $true)
            $RequestLine = $Reader.ReadLine()
            if ([string]::IsNullOrWhiteSpace($RequestLine)) { continue }

            # Drain headers
            while ($true) {
                $h = $Reader.ReadLine()
                if ([string]::IsNullOrEmpty($h)) { break }
            }

            $Parts = $RequestLine.Split(' ')
            $RawPath = if ($Parts.Length -ge 2) { $Parts[1] } else { "/" }
            $CleanPath = ($RawPath.Split('?')[0]).TrimStart('/')
            if ([string]::IsNullOrEmpty($CleanPath)) { $CleanPath = "index.html" }
            $CleanPath = [System.Uri]::UnescapeDataString($CleanPath)

            # Prevent directory traversal
            $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $CleanPath))
            if (-not $FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $FullPath -PathType Leaf)) {
                $Body = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
                $Header = "HTTP/1.1 404 Not Found`r`nContent-Type: text/plain; charset=utf-8`r`nContent-Length: $($Body.Length)`r`nConnection: close`r`n`r`n"
                $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($Header)
                $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
                $Stream.Write($Body, 0, $Body.Length)
                continue
            }

            $Ext = [System.IO.Path]::GetExtension($FullPath).ToLower()
            $ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
            $FileBytes = [System.IO.File]::ReadAllBytes($FullPath)
            $Header = "HTTP/1.1 200 OK`r`nContent-Type: $ContentType`r`nContent-Length: $($FileBytes.Length)`r`nCache-Control: no-cache`r`nConnection: close`r`n`r`n"
            $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($Header)
            $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
            $Stream.Write($FileBytes, 0, $FileBytes.Length)
        } catch {
            # Ignore client disconnects
        } finally {
            $Client.Close()
        }
    }
} finally {
    $Listener.Stop()
}
