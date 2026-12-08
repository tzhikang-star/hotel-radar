# -*- coding: utf-8 -*-
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = 'Qunar WeChat Bridge (Proxy: 8888 / Sync: 8766)'

Write-Host '================================================================' -ForegroundColor Cyan
Write-Host '  正在启动【去哪儿微信小程序旁路抓包同步桥】...' -ForegroundColor Green
Write-Host '  代理端口: 8888 (iPhone / PC微信填这个)' -ForegroundColor White
Write-Host '  同步端口: 127.0.0.1:8766 (Chrome比价看板自动连接)' -ForegroundColor White
Write-Host '================================================================' -ForegroundColor Cyan
Write-Host ''

try {
    $bridgeDir = $PSScriptRoot
    $addonFile = Join-Path $bridgeDir 'qunar_mitm_addon.py'
    if (-not (Test-Path -LiteralPath $addonFile)) {
        throw "找不到脚本文件: $addonFile"
    }

    # 打印所有有效局域网 IPv4 方便手机配置 PAC 自动代理
    $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' }
    if ($ips) {
        Write-Host '手机临时代理 PAC 地址（仅同步去哪儿时临时开启，同步完请改回关闭）：' -ForegroundColor Green
        foreach ($ip in $ips) {
            Write-Host ("  - http://{0}:8766/proxy.pac   ({1})" -f $ip.IPAddress, $ip.InterfaceAlias) -ForegroundColor Yellow
        }
        Write-Host '备用手动代理：对应 IP + 端口 8888' -ForegroundColor DarkGray
        Write-Host ''
    }

    # 切到脚本所在目录并使用纯英文相对文件名，彻底避免命令行中文编码问题
    Set-Location -LiteralPath $bridgeDir

    $mitmArgs = @(
        '--listen-host', '0.0.0.0',
        '--listen-port', '8888',
        '--set', 'block_global=false',
        '--set', 'flow_detail=0',
        '--set', 'http2=false',
        '--allow-hosts', 'qunar\.com',
        '--allow-hosts', 'qunarzz\.com',
        '--allow-hosts', 'mitm\.it',
        '-s', 'qunar_mitm_addon.py'
    )

    $mitmdumpCmd = Get-Command mitmdump -ErrorAction SilentlyContinue
    $uvCmd = Get-Command uv -ErrorAction SilentlyContinue
    $uvBuiltin = Join-Path $env:APPDATA 'com.brainmaker.client\cowork-updates\uv-binary\uv.exe'
    $uvLocal = Join-Path $env:USERPROFILE '.local\bin\uv.exe'

    if ($mitmdumpCmd) {
        Write-Host "[引擎] 使用本机 mitmdump: $($mitmdumpCmd.Source)" -ForegroundColor DarkGray
        & $mitmdumpCmd.Source @mitmArgs
    } elseif ($uvCmd) {
        Write-Host "[引擎] 使用 uv 启动 mitmproxy: $($uvCmd.Source)" -ForegroundColor DarkGray
        & $uvCmd.Source tool run --from mitmproxy mitmdump @mitmArgs
    } elseif (Test-Path -LiteralPath $uvLocal) {
        Write-Host "[引擎] 使用本机 uv 启动 mitmproxy: $uvLocal" -ForegroundColor DarkGray
        & $uvLocal tool run --from mitmproxy mitmdump @mitmArgs
    } elseif (Test-Path -LiteralPath $uvBuiltin) {
        Write-Host "[引擎] 使用内置 uv 启动 mitmproxy: $uvBuiltin" -ForegroundColor DarkGray
        & $uvBuiltin tool run --from mitmproxy mitmdump @mitmArgs
    } else {
        Write-Host '[首次运行] 新电脑尚未安装运行环境，正在自动安装轻量工具 uv（约需 15 秒，无需手动装 Python）...' -ForegroundColor Yellow
        irm https://astral.sh/uv/install.ps1 | iex
        $env:Path = "$env:USERPROFILE\.local\bin;$env:USERPROFILE\.cargo\bin;$env:Path"
        $uvAfter = Get-Command uv -ErrorAction SilentlyContinue
        if ($uvAfter) {
            Write-Host "[引擎] 安装成功，正在启动 mitmproxy..." -ForegroundColor Green
            & $uvAfter.Source tool run --from mitmproxy mitmdump @mitmArgs
        } elseif (Test-Path -LiteralPath $uvLocal) {
            & $uvLocal tool run --from mitmproxy mitmdump @mitmArgs
        } else {
            throw '自动安装 uv 未生效，请关闭窗口后重新双击一次本脚本，或手动安装 Python 3 后执行 pip install mitmproxy。'
        }
    }
} catch {
    Write-Host ''
    Write-Host '[启动失败] 详细报错信息如下：' -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    Write-Host ''
}
