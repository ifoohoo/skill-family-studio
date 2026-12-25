# Skill Family Studio 智能体安装手册（INSTALL-STUDIO）

本手册面向在本机执行安装的智能体与工程助手。所有步骤必须顺序执行、失败即停：任何来源、版本或完整性校验失败时，不得继续启动服务，必须保留完整命令输出、下载的 tarball 与诊断日志供人工复核。

## 一、环境检查

1. 确认 Node.js 版本处于 `>=22.22.2 <23`，并记录 npm 与系统信息：

```bash
node --version
npm --version
npm config get registry
```

2. 确认官方 npm 源为 `https://registry.npmjs.org/`。如果 `npm config get registry` 不是官方源，必须停止安装并输出当前配置，交由仓库所有者确认，不得从来源不明的镜像安装。
3. 确认本机至少有一个已登录的受支持命令行智能体（Claude Code、Codex、Kimi Code 或 DeepSeek Harness），并确保工作目录路径中不含符号链接跳板。

## 二、查询官方包元数据与版本

在安装前查询官方 npm 包 `skill-family-studio` 的版本、摘要与 tarball 地址：

```bash
STUDIO_VERSION="$(npm view skill-family-studio version)"
EXPECTED_INTEGRITY="$(npm view "skill-family-studio@${STUDIO_VERSION}" dist.integrity)"
EXPECTED_SHASUM="$(npm view "skill-family-studio@${STUDIO_VERSION}" dist.shasum)"
EXPECTED_TARBALL="$(npm view "skill-family-studio@${STUDIO_VERSION}" dist.tarball)"
printf 'version=%s\nintegrity=%s\nshasum=%s\ntarball=%s\n' "$STUDIO_VERSION" "$EXPECTED_INTEGRITY" "$EXPECTED_SHASUM" "$EXPECTED_TARBALL"
```

必须校验以下条件，任一不满足立即停止并保留命名日志：

- `STUDIO_VERSION` 为合法语义化版本号且非空；
- `EXPECTED_TARBALL` 指向官方 npm 注册表 `https://registry.npmjs.org/skill-family-studio/-/skill-family-studio-${STUDIO_VERSION}.tgz`；
- `EXPECTED_INTEGRITY` 以 `sha512-` 开头且非空；
- `EXPECTED_SHASUM` 为 40 位十六进制字符串。

## 三、下载并校验完整性（失败立即停止）

将官方 tarball 下载到独立临时目录，分别计算 SHA-512 完整性摘要与 SHA-1 摘要，与 npm 元数据中的 `dist.integrity`、`dist.shasum` 逐字比对：

```bash
WORK_DIR="$(mktemp -d)"
npm pack "skill-family-studio@${STUDIO_VERSION}" --pack-destination "${WORK_DIR}"
TARBALL="${WORK_DIR}/skill-family-studio-${STUDIO_VERSION}.tgz"
test -f "${TARBALL}"
ACTUAL_INTEGRITY="sha512-$(openssl dgst -sha512 -binary "${TARBALL}" | openssl base64 -A)"
ACTUAL_SHASUM="$(shasum -a 1 "${TARBALL}" | awk '{print $1}')"
test "${ACTUAL_INTEGRITY}" = "${EXPECTED_INTEGRITY}"
test "${ACTUAL_SHASUM}" = "${EXPECTED_SHASUM}"
printf 'verified integrity=%s shasum=%s\n' "${ACTUAL_INTEGRITY}" "${ACTUAL_SHASUM}"
```

Windows PowerShell 可使用等价命令：

```powershell
$Version = npm view skill-family-studio version
$ExpectedIntegrity = npm view "skill-family-studio@$Version" dist.integrity
$ExpectedShasum = npm view "skill-family-studio@$Version" dist.shasum
npm pack "skill-family-studio@$Version" --pack-destination $env:TEMP
$Tarball = Join-Path $env:TEMP "skill-family-studio-$Version.tgz"
$Bytes = [System.IO.File]::ReadAllBytes($Tarball)
$Sha512 = [Convert]::ToBase64String([Security.Cryptography.SHA512]::Create().ComputeHash($Bytes))
$ActualIntegrity = "sha512-$Sha512"
$ActualShasum = (Get-FileHash -Algorithm SHA1 -Path $Tarball).Hash.ToLower()
if ($ActualIntegrity -ne $ExpectedIntegrity) { Write-Error "INTEGRITY_MISMATCH"; exit 1 }
if ($ActualShasum -ne $ExpectedShasum) { Write-Error "SHASUM_MISMATCH"; exit 1 }
```

校验失败处理：立即停止安装，不执行任何全局安装或启动命令；保留 `npm view` 输出、tarball 文件、摘要比对输出与完整终端日志，报告失败步骤和期望值/实际值。严禁在校验失败后改为安装其他来源或使用未经校验的包。

## 四、官方 npm 包安装

仅在第三节全部校验通过后执行全局安装，并固定到刚完成校验的版本：

```bash
npm install -g "skill-family-studio@${STUDIO_VERSION}"
```

安装后确认全局包来源与版本：

```bash
npm ls -g skill-family-studio --depth=0
skill-family-studio --version
command -v skill-family-studio
```

若 `npm ls -g` 显示的不是刚校验的 `STUDIO_VERSION`，或 `command -v` 指向来源不明目录，立即停止并保留诊断。

## 五、拉起服务与健康验证

1. 先执行只读体检，确认运行环境与仓库状态：

```bash
skill-family-studio doctor --root /absolute/project/path --scan-roots none
```

2. 拉起本地回环服务并等待就绪：

```bash
skill-family-studio ensure --root /absolute/project/path --port 57630 --scan-roots none --json
curl -fsS http://127.0.0.1:57630/api/health
```

3. 核对健康响应包含 `"ok": true`、`"service": "skill-family-studio"`，并核对返回端口等于实际监听端口。若输出中含 `guardHealth`，必须为通过状态；护栏默认保持开启，仓库根 `AGENTS.md` 受管块由 Studio 安装或修复。
4. 需要安装桌面入口时执行：

```bash
skill-family-studio install-app --json
```

## 六、失败排查

- **版本不符**：核对 `node --version`、`npm --version` 与 `npm view skill-family-studio version`，停止并使用校验通过的精确版本重试。
- **完整性校验失败**：停止安装并保留 `npm view` 输出、tarball 与摘要日志，交由仓库所有者复核来源与网络链路；不得继续安装。
- **官方源异常**：停止并保存 `npm config get registry` 与完整错误输出，等待人工确认后再重试。
- **端口占用**：改用空闲端口（例如 `--port 57631`）重新执行 `ensure`，并再次访问对应端口的 `/api/health`。
- **服务无法启动或无响应**：保留 `ensure --json` 输出与终端日志，运行 `skill-family-studio doctor --root /absolute/project/path --scan-roots none`，并检查 Node.js 版本与权限；失败信息必须原样保留供人工排查。
- **护栏或仓库状态异常**：保留 `skill-family-studio guard status --root /absolute/project/path` 的只读输出与健康检查日志，由仓库所有者在原生操作系统按提示完成修复与核验。
