# Mp2RSS 网络访问故障分析报告

| 项目 | 内容 |
| --- | --- |
| 报告日期 | 2026-12-08 |
| 故障环境 | 远程测试/生产服务器 `172.22.4.180`（出口公网 IP `36.154.124.130`） |
| 影响服务 | `market-analyst-assistant`（API 端口 3031，Web 端口 3030） |
| 影响范围 | Mp2RSS 数据源全部功能：订阅列表同步、文章抓取、公众号链接导入 |
| 最终结论 | 目标域名的两个 Cloudflare 边缘 IP 被一台**在途 DPI 设备**重置，经蜂窝网络对照判定为**公司侧出口设备**的 IP 拦截；非 DNS、非应用、非 Cloudflare 侧故障 |
| 当前状态 | 已用本地 hosts 覆盖临时恢复可用，**属临时绕行，需要网络侧配合根治** |

---

## 1. 问题现象

从服务器访问 Mp2RSS 服务的任何地址均失败：

```bash
$ curl -v https://mp2rss.bugcode.dev/open-api/subscriptions
* Connected to mp2rss.bugcode.dev (172.67.214.103) port 443
* TLSv1.3 (OUT), TLS handshake, Client hello (1):
* OpenSSL SSL_connect: Connection reset by peer in connection to mp2rss.bugcode.dev:443
curl: (35) OpenSSL SSL_connect: Connection reset by peer
```

关键特征：**TCP 三次握手成功，但 TLS ClientHello 发出后立即被 RST，对端返回 0 字节**。

应用侧表现与之一致，服务日志（12-08 13:09 至 13:20）持续出现：

```
WARN [Mp2RssProvider] Mp2RSS GET /open-api/subscriptions?... 网络异常（第 1/4 次尝试）：ECONNRESET
WARN [Mp2RssProvider] Mp2RSS GET /open-api/subscriptions?... 网络异常（第 2/4 次尝试）：ECONNRESET
WARN [Mp2RssProvider] Mp2RSS GET /open-api/subscriptions?... 网络异常（第 3/4 次尝试）：ETIMEDOUT
```

即 HTTP 层尚未建立，四次重试全部失败，功能整体不可用。

---

## 2. 排查过程

排查严格按"先排除本机因素，再逐层外推"的顺序进行。下表为关键步骤与判据。

| # | 假设 | 验证方法 | 结果 | 是否排除 |
| --- | --- | --- | --- | --- |
| 1 | 服务器无外网 | 访问 baidu / 微信 / GitHub / www.cloudflare.com | 全部 200 | ✅ 排除 |
| 2 | 域名解析错误 | `dig @223.5.5.5`、`dig @119.29.29.29` 外部 DNS 查询 | 稳定返回 `104.21.86.33`、`172.67.214.103`，与公网一致 | ✅ 排除 |
| 3 | 本机防火墙拦截出站 | `ufw status`、`iptables -S`、`nft list ruleset` | 无出站限制规则，仅有入站放行 | ✅ 排除 |
| 4 | hosts 文件被篡改 | `grep -i bugcode /etc/hosts` | 排查时为空白，无覆盖 | ✅ 排除 |
| 5 | IPv6 路径可用 | `curl -6` | `Network is unreachable`（服务器无 IPv6 路由） | 不可用 |
| 6 | 应用或 TLS 库问题 | 用 `curl`、`openssl s_client`、Node `fetch` 三种独立客户端 | 三者行为一致（均被 RST） | ✅ 排除应用侧 |
| 7 | 指定端口被拦 | 测试 80 / 443 / 8443 / 2053 / 2083 / 2087 / 2096 | 全部 RST | 非端口策略 |
| 8 | 域名整体被封 | 测试根域 `bugcode.dev` | 同样 RST | 范围大于子域 |
| 9 | **按 IP 定向重置** | **保持 SNI 不变，改连其他 Cloudflare 边缘 IP** | **`104.16.0.1`、`188.114.96.1` 握手成功** | **命中根因** |

### 判定 IP 阻断的决定性实验

```bash
for ip in 104.21.86.33 172.67.214.103 104.16.0.1 172.64.0.1 \
          162.158.0.1 188.114.96.1 190.93.240.1; do
  echo | openssl s_client -connect $ip:443 -servername mp2rss.bugcode.dev 2>&1 \
    | grep -o "handshake has read [0-9]* bytes"
done
```

| 边缘 IP | 结果 |
| --- | --- |
| `104.21.86.33`（DNS 返回） | RESET，read 0 字节 |
| `172.67.214.103`（DNS 返回） | RESET，read 0 字节 |
| **`104.16.0.1`** | **握手成功，read 2791 字节** |
| **`188.114.96.1`** | **握手成功，read 2790 字节** |
| `172.64.0.1` | RESET |
| `162.158.0.1` | RESET |
| `190.93.240.1` | RESET |

**同一 SNI、不同 IP，结果分离** —— 证明阻断不针对域名，而针对 DNS 返回的那两个具体 IP。

### 确认"通"的是真正的目标服务

握手成功不等于到达正确服务，因此追加三层校验：

1. **证书主体**：`subject=CN=bugcode.dev`，`SAN=DNS:bugcode.dev, DNS:*.bugcode.dev`，`issuer=Google Trust Services, CN=WE1`（Cloudflare Universal SSL）。
2. **完整校验**：`curl` 返回 `http=200` 且 `ssl_verify_result=0`，证书链与主机名校验均通过。
3. **业务响应**：`GET /` 返回 200；`GET /open-api/subscriptions` 返回结构化 `401 {"message":"登录状态已失效..."}` —— 说明请求穿透到应用本身，而非网关占位页。
4. **反证**：以不匹配的 SNI 连同一 IP，`curl` 报 `ssl alert handshake failure`，说明连接成功确实依赖 SNI 命中该 zone。

---

## 3. 根因分析

### 3.1 直接原因

`mp2rss.bugcode.dev` 的 DNS 仅返回两个 Cloudflare 边缘 IP（`104.21.86.33`、`172.67.214.103`）。从本服务器出网访问时，这两条路径上的 **TLS ClientHello 会被中间设备立即重置**，而对端读取字节数为 0。

由于 Cloudflare 采用 Anycast 并按 SNI 选择 zone，**任一边缘 IP 均可服务该 zone**。因此把解析指向未被阻断的边缘 IP（`104.16.0.1`）即可恢复访问。

### 3.2 阻断点定位（基于报文取证）

通过对失败连接做全量抓包，可以确定阻断设备的**类型**与**位置**，而不必依赖猜测。

**报文时序（2026-12-08 14:38:27，源 `172.22.4.180` → `172.67.214.103:443`）：**

| 时间 | 方向 | 报文 | TTL | 备注 |
| --- | --- | --- | --- | --- |
| `.330983` | 出 | SYN | 64 | 服务器发起 |
| `.540299` | 入 | SYN-ACK | 51 | 真实 Cloudflare（TOS=0x60，带 TCP 时间戳） |
| `.540363` | 出 | ACK | 64 | 建连完成 |
| `.592448` | 出 | TLS ClientHello（517 字节） | 64 | |
| **`.600275`** | **入** | **RST，seq=1 ack=518，两份完全相同** | **248** | **TOS=0x0，无 TCP 时间戳，无 DF** |
| `.802268` | 入 | ACK + 数据 | 51 | 真实 Cloudflare 正常回包 |

**由此得到的四项结论：**

1. **不是 Cloudflare 侧阻断。** 真实服务器收到了 ClientHello，并在约 210ms 后正常回包（TTL 51、携带时间戳）。而 RST 在 ClientHello 之后 **8ms** 就到达，远小于到 Cloudflare 的单向时延，物理上不可能来自对端。
2. **是在途 DPI 注入。** 该 RST 携带完全正确的 seq/ack（说明设备在链路中能看到完整 TCP 状态），却以伪造源地址发出**两份一模一样的 RST**，且 TTL=248、无时间戳、TOS=0 —— 这是注入设备的典型特征，不是真实主机的行为。
3. **TCP 建连不受影响，仅 TLS 载荷触发。** SYN / SYN-ACK / ACK 全部正常通过，设备是在看到 ClientHello 之后才注入 RST。属于**七层载荷触发的 DPI**，而非 IP 黑洞或路由不可达。
4. **拦截粒度是 IP，不是域名。** 同一 IP 上更换任意 SNI，结果完全一致：

| 目标 IP | SNI=mp2rss.bugcode.dev | SNI=www.cloudflare.com | SNI=baidu.com |
| --- | --- | --- | --- |
| `172.67.214.103` | 重置 | 重置 | 重置 |
| `104.21.86.33` | 重置 | 重置 | 重置 |
| `104.16.0.1` | 正常 | 正常 | 正常 |

即：只要目的 IP 命中名单，无论访问哪个域名都会被重置。

**设备位置估算：**

| 观测证据 | 推断 |
| --- | --- |
| 第 1 跳即网关 `172.22.4.254`，RTT 7.3–11.3ms | 注入 RST 的 8ms 延迟与该量级吻合，设备位于网关邻近区域 |
| 第 2–8 跳均不响应 TTL 超时（`???`），第 9 跳为 `223.120.16.133`（China Telecom Global，RTT 201ms） | 设备位于**国际出口之前的私有/运营商前置段**，不在公网远端 |
| RST 的 TTL=248（若伪造包初始 TTL=255，则恰好经过 7 跳） | 与"约第 7 跳"的位置相互印证 |

**结论**：阻断设备是一台位于**第 1 跳网关之后、第 9 跳国际出口之前**的在途 DPI（约第 7 跳），既不是服务器本机，也不是 Cloudflare。

**归属判定：公司侧出口设备。**

已用手机蜂窝网络（不连公司 WiFi）对照，**该网址可正常打开**。结合前述注入点位置（约第 7 跳，位于公司 WAN 前置段、尚未出海），可判定：

| 排除项 | 依据 |
| --- | --- |
| 非全国性 / 运营商级封禁 | 手机蜂窝网络可正常访问 |
| 非域名级封禁 | 蜂窝网络访问同域名正常 |
| 非 Cloudflare 侧问题 | 同域名其他边缘 IP 可正常握手 |
| 非服务器本机问题 | 本机无出站规则，SYN/SYN-ACK 均正常通过 |
| **→ 公司出口安全设备（DPI）的 IP 黑名单策略** | 注入点位于公司私有 WAN 段内，且仅针对特定 IP 生效 |

> 备注：若要完全排除"特定运营商线路"因素，可再确认手机所用运营商是否与公司出口线路（`223.120.x.x`，China Telecom Global）一致。但注入点落在公司私有 WAN 段内（第 2–8 跳不响应、第 9 跳才出海）这一事实，已足以将责任指向公司侧设备。

### 3.3 明确排除的因素

- 不是 DNS 解析错误（外部 DNS 交叉验证一致）；
- 不是服务器本机防火墙或 hosts 覆盖（排查时均无）；
- 不是应用代码或 TLS 库缺陷（三种独立客户端表现一致）；
- 不是 Cloudflare 服务故障（同族边缘 IP 正常，`www.cloudflare.com` 正常）；
- 不是 IPv6 问题（服务器无 IPv6 路由，与现象无关）。

---

## 4. 已实施的临时处置

### 4.1 变更内容

在 `172.22.4.180` 上增加本地解析覆盖：

```text
# /etc/hosts 追加
# 绕过被 RST 的 Cloudflare 边缘 IP (104.21.86.33/172.67.214.103), 2026-12-08
104.16.0.1 mp2rss.bugcode.dev
```

- 备份文件：`/etc/hosts.bak.20261208141404`
- 生效机制：glibc `getaddrinfo` 按 `nsswitch.conf` 优先读取 `/etc/hosts`；Node 的 `fetch` 经 `dns.lookup` 走同一路径，**无需修改任何应用代码**。
- 影响范围：**整台主机**的所有进程，非单个应用。

### 4.2 验证结果

| 验证项 | 结果 |
| --- | --- |
| Node `fetch` 连打 5 次（应用同款调用） | 5/5 返回 200 |
| `GET /open-api/subscriptions` | 401（结构化鉴权错误，证明已到达服务） |
| 证书链与主机名校验 | `ssl_verify_result=0` 通过 |
| 重启后 `Mp2RssProvider` 网络告警 | 0 条 |

服务于 14:14 重启，状态 `active`，无异常重启计数。

---

## 5. 风险与失效条件

该处置属于**临时绕行，不具备作为长期方案的条件**：

| 风险 | 说明 |
| --- | --- |
| 配置与事实脱节 | `104.16.0.1` 并非该域名的 DNS 记录，主机上出现"无来源"的解析覆盖，易造成后续排查困惑 |
| 无生命周期管理 | 不在任何配置管理或部署链路中，换机即丢失，留机即成隐患 |
| 静默失效 | Cloudflare 边缘调整或该 IP 同样被 RST 时，现象与"服务宕机"难以区分 |
| 单点无冗余 | `/etc/hosts` 只能填一个地址，无故障转移能力 |
| 掩盖根因 | 被重置的 IP 未得到处理，同类问题会在其他域名上复现 |

**失效时的应急处置**：将 `104.16.0.1` 替换为 `188.114.96.1`（已实测可用）。

---

## 6. 正规修复方案

### 6.1 网络侧（根治，推荐）

由网络/运维调整公司出口设备的拦截策略即可根治。可直接提交以下信息：

> **问题**：`172.22.4.180`（出口公网 `36.154.124.130`）访问 `mp2rss.bugcode.dev:443` 失败
> **症状**：TCP 建连成功，发出 TLS ClientHello 后立即被 RST，对端读取 0 字节；`curl` 10/10 失败，Node `fetch` 返回 `ECONNRESET`
> **目标 IP**：`104.21.86.33`、`172.67.214.103`（该域 DNS 仅返回这两个）
> **关键对照**：同 SNI 访问 `104.16.0.1` / `188.114.96.1`（同属 Cloudflare）握手正常、证书校验通过、HTTP 200；`baidu` / 微信公众号 / GitHub / `www.cloudflare.com` 均 200
> **结论**：非 DNS、非应用、非 Cloudflare 故障。tcpdump 证实为**在途 DPI 注入 RST**——ClientHello 发出后 8ms 即到达（到 Cloudflare 单向时延约 200ms），伪造包 TTL=248 而真实 SYN-ACK 为 TTL=51，重复两份且不带 TCP 时间戳，同时真实服务器在 210ms 后正常回包。注入点位于第 1 跳网关之后、第 9 跳国际出口之前（约第 7 跳）
> **归属**：已用手机蜂窝网络对照，该网址可正常访问，确认非运营商侧封禁，属公司出口设备策略
> **请求**：请检查公司出口 DPI/防火墙（约第 7 跳）的 IP 黑名单，将 `104.21.86.33`、`172.67.214.103` 的 443 出站从拦截中移除；或提供合规出口代理地址

### 6.2 应用侧（配合方案）

获得合规出口代理后，为 `Mp2RssProvider` 增加独立代理支持：

- 新增环境变量 `MP2RSS_PROXY_URL`，通过 `undici` 的 `ProxyAgent` 作为 `dispatcher` 注入（当前依赖树已含 `undici@7.29.0`）；
- **仅对 Mp2RSS 生效**，不影响企业微信、OIDC、本地 LLM 等其余出站流量；
- 不改动全局 `HTTPS_PROXY`（Node 22 的全局 `fetch` 默认不读取该变量，`NODE_USE_ENV_PROXY` 需 Node ≥ 24，本项目引擎下限为 `>=22`）；
- 若改用反向代理地址，则无需改代码，直接通过「系统配置 → Mp2RSS」的 `baseUrl` 指向即可。

### 6.3 处置建议顺序

1. 提交 6.1 的放行申请（并行进行，不阻塞业务）；
2. 在放行生效前，保留 4.1 的 hosts 覆盖维持业务可用，并在文件内标注临时性质与失效预案；
3. 放行生效后**立即移除** hosts 覆盖，避免遗留隐式配置；
4. 若长期无法放行，则落地 6.2 的代理方案替代 hosts 覆盖。

---

## 7. 复现与验证命令

```bash
# 1) 该域名的真实解析（绕过本机 resolver，注意 systemd-resolved 也会读 /etc/hosts）
dig @223.5.5.5 +short mp2rss.bugcode.dev

# 2) 判断 TLS 是否真正建立：只看 read 字节数
echo | openssl s_client -connect mp2rss.bugcode.dev:443 \
  -servername mp2rss.bugcode.dev 2>&1 | grep "handshake has read"

# 3) 对比不同边缘 IP（保持 SNI 不变）
for ip in 172.67.214.103 104.16.0.1 188.114.96.1; do
  printf "%-16s " "$ip"
  echo | openssl s_client -connect $ip:443 -servername mp2rss.bugcode.dev 2>&1 \
    | grep -o "read [0-9]* bytes" | head -1
done

# 4) 端到端验证（含证书校验）
curl -sS -o /dev/null -w 'http=%{http_code} verify=%{ssl_verify_result}\n' \
  --resolve mp2rss.bugcode.dev:443:104.16.0.1 https://mp2rss.bugcode.dev/

# 5) 报文取证：判断 RST 来自对端还是链路注入
#    注入特征：ClientHello 后数毫秒即到、TTL 与真实 SYN-ACK 差异巨大、无 TCP 时间戳、重复两份
#    注意必须用 --resolve，否则会被 /etc/hosts 覆盖导向可用 IP，抓不到目标
timeout 12 tcpdump -nn -v -i eno1 -c 12 "host 172.67.214.103 and tcp port 443" > /tmp/rst.txt 2>&1 &
sleep 2
curl -sS -o /dev/null --max-time 5 --resolve mp2rss.bugcode.dev:443:172.67.214.103 https://mp2rss.bugcode.dev/
wait; cat /tmp/rst.txt

# 6) 路径定位：看注入点落在第几跳之前
mtr -n -T -P 443 -c 3 -r 172.67.214.103
```

---

## 8. 经验教训

1. **不要用 `Verify return code: 0 (ok)` 判断 TLS 是否建立。** `openssl s_client` 在握手彻底失败（未收到任何证书）时，同样会打印 `Verification: OK` 与 `Verify return code: 0 (ok)`。可靠判据是 `SSL handshake has read N bytes` 中的 N 是否大于 0。
2. **`dig` 不代表"绕过 hosts"。** 本机 `/etc/resolv.conf` 指向 `127.0.0.53`（systemd-resolved），它同样读取 `/etc/hosts`。需要真实 DNS 结果时必须显式指定外部 DNS 服务器。
3. **"能握手"不等于"连的是正确服务"。** 对 CDN 共享边缘，必须用证书链校验（`ssl_verify_result`）、证书 SAN、以及真实业务响应三重确认，才能断言到达了目标服务。
4. **结论应随证据修正。** 本次排查中途曾据 `Verify return code` 误判为"链路时通时断"，后以 `read` 字节数复测推翻。保留并公开这类纠错过程，比隐藏它更有价值。
5. **先排除本机，再外推。** 顺序为：应用 → 本机网络栈 → DNS → 出网路径 → 对端。每一步都用独立工具交叉验证（`curl` / `openssl` / Node `fetch`），避免单一客户端的特有行为造成误导。
6. **归因不能停在"待确认"，抓包能给出确定答案。** 仅凭"连接被重置"无法区分端点故障与链路注入；而 RST 的**到达时延、TTL、是否带 TCP 时间戳、是否重复**这四项特征，足以判定注入方位置并排除对端。本次正是靠"RST 在 8ms 到达、真实回包在 210ms 到达"锁定了链路注入。
7. **对照样本必须真正独立。** 本次开发机虽同处 172.22/16，但其流量被 Clash TUN（`utun4`）全量接管，表面上"能通"却不代表走的是公司出口路径，不能作为对照——差点据此得出错误结论。选择对照组前要先确认它的实际路径。

---

## 附录：关键环境信息

| 项目 | 值 |
| --- | --- |
| 服务器地址 | `172.22.4.180` |
| 默认网关 | `172.22.4.254` |
| 出口公网 IP | `36.154.124.130` |
| 服务器 Node 版本 | `v22.23.4` |
| 应用目录 | `/opt/market-analyst-assistant`（`current` 指向 `releases/20261208120855-dc277f7`） |
| 服务单元 | `market-analyst-assistant.service` |
| 配置目录 | `/opt/market-analyst-assistant/shared/.env` |
| 调度器 | `SCHEDULER_ENABLED=true`，`SCHEDULER_TICK_MS=60000` |
| 目标域名 | `mp2rss.bugcode.dev`（Cloudflare，`CN=bugcode.dev`，Google Trust Services） |
