# keyproof

判 HTTP 键健全性。

> **一把键健全，当且仅当：录制里观测到的、确实改变了响应的每一个维度，都被这把键区分。**

这句话有两个实例，本工具两个都判：

| 键 | 定义 | 谁在用 |
|---|---|---|
| **缓存键** | `(method, 规范化 URI) × Vary 列出的字段` | CDN、反向代理、Service Worker、框架的页面缓存 |
| **分区键** | `(顶层站点, cookie 的域)` | CHIPS / `Partitioned` cookie |

零依赖、离线、Node ≥ 20、MIT。输入是一份 HAR 或简化录制，输出是「哪把键漏了哪个维度」以及一个三值结论。

---

## 它解决的问题

**一、`Vary` 漏字段，缓存把 A 的内容发给 B。**
`Vary` 是 HTTP 里唯一声明"这个响应随什么变"的机制，但它有三个常见错法：完全没写、写了但漏了真正在变的那个头、同一个 URL 的两条响应写了不一样的 `Vary`。三者都不会报错 —— 缓存照样工作，只是偶尔把别人的内容发给你。这类 bug 只在流量足够大、语言/设备/登录态足够杂的时候才显形，而那时已经很难复现了。

**二、`Partitioned` 加了，但分区没生效。**
CHIPS 的规则很短：`Partitioned` 必须带 `Secure`，否则整条 `Set-Cookie` 被拒收；分区键是 `(顶层站点, cookie 域)`；同名 cookie 不能既有分区版本又有非分区版本 —— 否则同一个请求会带上两条同名 cookie，服务端取第一个，分区等于白做。前两条写错了浏览器会静默丢弃，第三条完全不报错，只是隔离失效。

**三、两把键的交点。**
共享可缓存的响应里带 `Set-Cookie`（或带一个分区 cookie），是唯一会让"用户 A 的 cookie 被发给用户 B"的路径。缓存键里没有用户维度，`Vary` 又常常没列 `Cookie` —— 这条路径上，缓存和 cookie 各自都"看起来配置对了"。

## 它不做什么

- **不构造键，只读声明 + 读观测。** 本项目没有"键函数"可传 —— 键从 `Vary` / `Partitioned` 这些**声明**里读出来，维度从**录制**里观测出来，判的是这两者对不对得上。
- **不做黑盒差分。** 那是 [cacheproof](https://github.com/LanYangYangCN/cacheproof) 的对象：给它一个键函数，它构造输入、比对输出、找碰撞。本项目不碰键函数，所以两者形状不重复。
- **不判 cookie 的接收/删除/排序。** 那是 [cookiejarproof](https://github.com/LanYangYangCN/cookiejarproof) 的对象。这里只取分区键需要的三个输入：`Partitioned`、`Secure`、`Domain`。
- **不是完整 PSL。** 内嵌的多标签后缀表只覆盖常见项（`co.uk`、`com.cn`、`github.io` 等）。未命中时按"最后两段"处理 —— 宁可漏判，也不要误判（误报比漏报更致命）。

---

## 快速开始

不需要安装任何东西：

```bash
git clone https://github.com/LanYangYangCN/keyproof
cd keyproof
node bin/keyproof.mjs examples/vary-missing.json
```

### 一条真碰撞

同一个 URL、只有 `accept-language` 不同、响应也不同，而响应没有 `Vary`：

```console
$ node bin/keyproof.mjs examples/vary-missing.json
keyproof 0.1.0 · 简单格式 · 2 条记录（2 条有响应）

结论
  维度    判定     依据
  缓存键  refuted  观测到 1 处键未覆盖的变化（KP001）
  分区键  none     录制里没有分区 cookie，这一维不适用
  整体    error    有错误

  被证伪 / 不适用 · 主键 1 组（1 组出现多次，共 1 对可比）

问题（1 条）

  KP001 · 错误 · 第 1 条
    两次请求的 URL 与方法完全相同，只有这些请求头不同：accept-language（Vary 没列它们），响应却不同 —— 缓存会把其中一条发给另一条的请求方
    原始：https://app.example.com/api/items

主键分组（1 组）
  #  主键                                   次数  见证
  1  GET https://app.example.com/api/items  2     碰撞

退出码 1
```

要点：`缓存键  refuted` 是枚举值，不是"发现问题"这种话；`只有这些请求头不同：accept-language（Vary 没列它们）` 是归因 —— 屏幕上说的原因就是真原因。

### 键本身在漂的时候，不说"没问题"

同一个主键下两条响应的 `Vary` 声明不同 —— 缓存里先存了哪一条，决定了后续谁能命中：

```console
$ node bin/keyproof.mjs examples/vary-inconsistent.json
keyproof 0.1.0 · 简单格式 · 2 条记录（2 条有响应）

结论
  维度    判定     依据
  缓存键  unknown  同一主键下的 Vary 声明不一致，哪一份生效取决于先存了哪一条
  分区键  none     录制里没有分区 cookie，这一维不适用
  整体    error    有错误

  不可判 / 不适用 · 主键 1 组（1 组出现多次，共 1 对可比）

问题（1 条）

  KP002 · 错误 · 第 1 条
    同一主键（GET https://app.example.com/api/items）下 Vary 声明不一致：一条是「accept-language」，另一条是「accept-encoding」 —— 缓存里先存了哪一条，决定了后续谁能命中
    原始：accept-language

主键分组（1 组）
  #  主键                                   次数  见证
  1  GET https://app.example.com/api/items  2     Vary 声明不一致

退出码 1
```

`缓存键` 是 `unknown` 而不是 `proven`：判据所依赖的键还没定下来，"未观测到碰撞"这句话在这里没有意义。

### 响应全部相同 ≠ 键健全

```console
$ node bin/keyproof.mjs examples/stable.json
keyproof 0.1.0 · 简单格式 · 2 条记录（2 条有响应）

结论
  维度    判定     依据
  缓存键  unknown  有多次请求，但响应全部相同 —— 没有变化可归因
  分区键  none     录制里没有分区 cookie，这一维不适用
  整体    notes    只有提示

  不可判 / 不适用 · 主键 1 组（1 组出现多次，共 1 对可比）

问题（1 条）

  KP008 · 提示 · 第 1 条
    同一主键（GET https://app.example.com/health）出现 2 次，响应签名全部相同 —— 这一组没有观测到变化，因此不构成「键健全」的证据

主键分组（1 组）
  #  主键                                次数  见证
  1  GET https://app.example.com/health  2     响应全部相同

退出码 0
```

两次请求拿到一模一样的内容，什么维度在起作用无从判断。这是**真空通过**，必须落成 `unknown`：

```
缓存键  unknown  有多次请求，但响应全部相同 —— 没有变化可归因
```

### 两把键的交点

共享可缓存的响应里设置分区 cookie：

```console
$ node bin/keyproof.mjs examples/shared-partitioned.json
keyproof 0.1.0 · 简单格式 · 2 条记录（2 条有响应）

结论
  维度    判定     依据
  缓存键  unknown  有多次请求，但响应全部相同 —— 没有变化可归因
  分区键  proven   2 条分区 cookie 都带 Secure、没有同名混用、顶层站点可判
  整体    error    有错误

  不可判 / 未观测到反例 · 主键 1 组（1 组出现多次，共 1 对可比）

问题（5 条）

  KP030 · 错误 · 第 1 条
    可共享缓存（s-maxage=300）的响应里带了 1 条 Set-Cookie —— 缓存键不含用户维度，这条响应连同 cookie 会被原样发给下一个请求方
    原始：seg=1; Partitioned; Secure; Path=/

  KP032 · 警告 · 第 1 条
    可共享缓存（s-maxage=300）的响应里设置了分区 cookie（seg）—— 响应一旦被共享缓存复用，分区就被抹平成"一个分区"
    原始：seg=1; Partitioned; Secure; Path=/

  KP008 · 提示 · 第 1 条
    同一主键（GET https://cdn.example.net/seg）出现 2 次，响应签名全部相同 —— 这一组没有观测到变化，因此不构成「键健全」的证据

  KP030 · 错误 · 第 2 条
    可共享缓存（s-maxage=300）的响应里带了 1 条 Set-Cookie —— 缓存键不含用户维度，这条响应连同 cookie 会被原样发给下一个请求方
    原始：seg=1; Partitioned; Secure; Path=/

  KP032 · 警告 · 第 2 条
    可共享缓存（s-maxage=300）的响应里设置了分区 cookie（seg）—— 响应一旦被共享缓存复用，分区就被抹平成"一个分区"
    原始：seg=1; Partitioned; Secure; Path=/

主键分组（1 组）
  #  主键                             次数  见证
  1  GET https://cdn.example.net/seg  2     响应全部相同

退出码 1
```

`KP030` 说的是"共享缓存里不该有 `Set-Cookie`"，`KP032` 说的是"分区一旦被共享缓存复用就抹平成一个分区" —— 两条都成立，角度不同。

### 证据不足就退 3

跨站上下文里设置分区 cookie，但缺 `Origin` / `Referer`，顶层站点判不出来：

```console
$ node bin/keyproof.mjs examples/top-level-unknown.json
keyproof 0.1.0 · 简单格式 · 2 条记录（2 条有响应）

结论
  维度    判定       依据
  缓存键  unknown    有多次请求，但响应全部相同 —— 没有变化可归因
  分区键  unknown    顶层站点判不出来，分区键算不出来
  整体    abstained  证据不足（弃权）

  不可判 / 不可判 · 主键 1 组（1 组出现多次，共 1 对可比）

问题（3 条）

  KP008 · 提示 · 第 1 条
    同一主键（GET https://app.example.com/a）出现 2 次，响应签名全部相同 —— 这一组没有观测到变化，因此不构成「键健全」的证据

  KP040 · 提示 · 第 1 条
    顶层站点判不出来（没有 sec-fetch-site 也没有 Origin/Referer），但这条响应设置了 1 条 cookie —— 分区键不可判

  KP040 · 提示 · 第 2 条
    顶层站点判不出来（没有 sec-fetch-site 也没有 Origin/Referer），但这条响应设置了 1 条 cookie —— 分区键不可判

主键分组（1 组）
  #  主键                           次数  见证
  1  GET https://app.example.com/a  2     响应全部相同

退出码 3
```

分区键算不出来，所以 `分区键  unknown`，退出码 `3`。**它不会退回"同站"这个默认值** —— 那会让所有 CHIPS 判据失效。

### 看它到底把什么当键

```console
$ node bin/keyproof.mjs keys examples/slash-differs.json
缓存键（宽松规范化层）· 3 条

  #  方法  主键                             次键（Vary）
  1  GET   https://app.example.com/report   accept-language=en
  2  GET   https://app.example.com/report   accept-language=zh
  3  GET   https://app.example.com/report/  accept-language=en

退出码 0
```

### 看可缓存性是怎么判的

```console
$ node bin/keyproof.mjs vary examples/shared-partitioned.json
Vary 与可缓存性 · 2 条

  #  Vary    可共享缓存  依据          Age
  1  （无）  shared      s-maxage=300  —
  2  （无）  shared      s-maxage=300  —

退出码 0
```

`可共享缓存` 这一列是 `shared` / `private` / `uncacheable` / `unknown` 四值。`unknown` 表示"没有任何显式缓存指令"或"只有 `max-age` 没有 `public`/`s-maxage`" —— 这时共享缓存存不存取决于实现，判据里不会把它当成 `shared`。

### 规则表

```console
$ node bin/keyproof.mjs rules
规则表（24 条）

  KP001 · 错误 · 键碰撞：主键与全部次键都相同，响应却不同
    条件：同一 (method, URI) 上两次响应不同，而 Vary 列出的每个字段在两次请求里取值相同
    见证：examples/vary-missing.json

  KP002 · 错误 · 同一 URI 的 Vary 声明不一致
    条件：同一主键下两条响应的 Vary 字段集合不同
    见证：examples/vary-inconsistent.json

  KP003 · 错误 · Cache-Control 自相矛盾
    条件：no-store 与 public/s-maxage 并存，或 private 与 public/s-maxage 并存
    见证：examples/cc-contradiction.json

  KP004 · 警告 · Vary 字段名不规范
    条件：Vary 里有重复字段、非小写字段、不是 token 的字段，或空项
    见证：examples/vary-malformed.json

  KP005 · 错误 · 规范化等价的 URL 拿到了不同响应
    条件：两条 URL 在宽松规范化后仍不同、但解码后相同（`%2F` 与 `/`），响应却不同 —— 先解码再比较的实现会把它们合并
    见证：examples/equiv-differs.json

  KP006 · 警告 · 易被合并的 URL 拿到了不同响应
    条件：两条 URL 只差尾斜杠、query 参数顺序或 path 大小写，响应却不同（多数 CDN 会合并）
    见证：examples/slash-differs.json

  KP007 · 警告 · URL 里有非法的百分号转义
    条件：% 后面不是两位十六进制，不同实现的键会算出不同结果
    见证：examples/bad-percent.json

  KP008 · 提示 · 同一主键的多次响应完全一致（未观测到碰撞）
    条件：同一 (method, URI) 出现 ≥2 次，响应签名全部相同
    见证：examples/stable.json

  KP009 · 错误 · 不可缓存的方法声明了缓存时长
    条件：POST/PUT/PATCH/DELETE 等方法的响应带 max-age 或 s-maxage
    见证：examples/post-maxage.json

  KP010 · 警告 · Vary 列了从未变过的字段（过细，白丢命中率）
    条件：同一主键下的多次请求里，某个 Vary 字段取值始终相同
    见证：examples/vary-redundant.json

  KP011 · 提示 · 有 Age 头但没有任何显式缓存时长
    条件：响应带 Age，但 Cache-Control 里没有 max-age / s-maxage
    见证：examples/age-no-maxage.json

  KP020 · 错误 · Partitioned 缺少 Secure（整条被拒收）
    条件：Set-Cookie 带 Partitioned 但没有 Secure
    见证：examples/chips-no-secure.json

  KP021 · 错误 · 同名 cookie 同时存在分区与非分区形式
    条件：同一个 cookie 名在录制里既有 Partitioned 版本又有非 Partitioned 版本
    见证：examples/chips-mixed.json

  KP022 · 警告 · 分区 cookie 带了 Domain（作用域比分区宽）
    条件：Partitioned 与 Domain 属性同时出现
    见证：examples/chips-domain.json

  KP023 · 警告 · Partitioned 只出现在同站上下文里（分区没有实际用途）
    条件：带 Partitioned 的 cookie 全部设置在顶层站点 == 请求主机站点的上下文
    见证：examples/chips-first-party.json

  KP024 · 提示 · 跨站上下文的 cookie 没有加 Partitioned
    条件：在 sec-fetch-site: cross-site 的响应里设置 cookie，但没有 Partitioned
    见证：examples/chips-third-party.json

  KP030 · 错误 · 共享可缓存的响应里带 Set-Cookie
    条件：可缓存性为 shared，而响应有 Set-Cookie —— 缓存键不含用户维度，cookie 会被发给别人
    见证：examples/shared-set-cookie.json

  KP031 · 错误 · 个性化响应被共享缓存：Cookie 变了但 Vary 没列 Cookie
    条件：两次请求的 Cookie 不同、响应不同、Vary 未覆盖 cookie，且响应可共享缓存
    见证：examples/vary-cookie-missing.json

  KP032 · 警告 · 分区 cookie 落在共享缓存上（分区被缓存抹平）
    条件：可缓存性为 shared，而响应设置了 Partitioned cookie
    见证：examples/shared-partitioned.json

  KP033 · 警告 · Vary: Cookie 与 s-maxage 并存
    条件：Vary 覆盖 cookie，同时又声明了 s-maxage
    见证：examples/vary-cookie-smaxage.json

  KP040 · 提示 · 顶层站点无法判定（弃权）
    条件：跨站请求缺 Origin/Referer，或 Origin 是另一台主机但没有 sec-fetch-site
    见证：examples/top-level-unknown.json

  KP041 · 提示 · 没有任何主键出现两次，键健全性整体不可判（弃权）
    条件：录制里每个 (method, URI) 都只出现一次
    见证：examples/single-request.json

  KP042 · 提示 · 响应缺失，无法参与键判定（弃权）
    条件：某条 entry 的 response 缺失或 status 为 0
    见证：examples/no-response.json

  KP043 · 提示 · 两套键实现结论不一致（弃权）
    条件：主实现与第二实现算出的主键（规范化 URL）不同
    见证：examples/url-space.json

退出码 0
```

### 八个场景跑一遍

```console
$ node examples/demo.mjs
keyproof demo · 8 个场景

[1] Vary 漏了真正改变了响应的维度
    同一个 URL、只有 accept-language 不同、响应也不同，而响应没有 Vary —— 缓存必然串味。
    缓存键=refuted 分区键=none 退出码=1
    findings: KP001
    ok

[2] Vary 覆盖了那个维度
    同样的两条请求，加上 Vary: accept-language 之后就是健全的 —— 键把变化接住了。
    缓存键=proven 分区键=none 退出码=0
    findings: （无）
    ok

[3] 响应全部相同 —— 这不是"健全"，是"没有证据"
    两次请求拿到一模一样的内容，什么维度在起作用无从判断。真空通过必须落成 unknown。
    缓存键=unknown 分区键=none 退出码=0
    findings: KP008
    ok

[4] Partitioned 缺 Secure —— 分区键根本不存在
    浏览器会整条拒收这条 Set-Cookie，所以"分区"这件事没有发生。
    缓存键=unknown 分区键=refuted 退出码=1
    findings: KP020, KP041
    ok

[5] 同名 cookie 两种版本并存 —— 分区白做
    同一个请求会同时带上分区与非分区两条同名 cookie，服务端取第一个，分区等于没加。
    缓存键=unknown 分区键=refuted 退出码=1
    findings: KP021, KP040, KP040, KP041
    ok

[6] 共享缓存里带 Set-Cookie
    缓存键里没有用户维度，这条响应连同它的 cookie 会被原样发给下一个请求方。
    缓存键=unknown 分区键=none 退出码=1
    findings: KP030, KP041
    ok

[7] Cookie 是个性化维度，而 Vary 没列它
    两次请求 Cookie 不同、响应也不同，响应又能被共享缓存存下来 —— 这是 KP031 的完整故事。
    缓存键=refuted 分区键=none 退出码=1
    findings: KP031
    ok

[8] 两套主键实现不一致 —— 弃权，而不是挑一个看起来对的
    URL 里有裸空格：主实现保留原样，WHATWG 序列化器编码成 %20。键本身不确定。
    缓存键=unknown 分区键=none 退出码=3
    findings: KP008, KP043, KP043
    ok

全部通过（18 项断言，8 个场景）
退出码 0
```

---

## 规则

共 24 条，分四段。编号不是装饰：**段号就是判据所属的层**，sync 会核对段内连续、无越界。

| 编号 | 严重度 | 判什么 |
|---|---|---|
| `KP001` | 错误 | 键碰撞：主键与全部次键都相同，响应却不同 |
| `KP002` | 错误 | 同一 URI 的 Vary 声明不一致 |
| `KP003` | 错误 | Cache-Control 自相矛盾 |
| `KP004` | 警告 | Vary 字段名不规范 |
| `KP005` | 错误 | 规范化等价的 URL 拿到了不同响应 |
| `KP006` | 警告 | 易被合并的 URL 拿到了不同响应 |
| `KP007` | 警告 | URL 里有非法的百分号转义 |
| `KP008` | 提示 | 同一主键的多次响应完全一致（未观测到碰撞） |
| `KP009` | 错误 | 不可缓存的方法声明了缓存时长 |
| `KP010` | 警告 | Vary 列了从未变过的字段（过细，白丢命中率） |
| `KP011` | 提示 | 有 Age 头但没有任何显式缓存时长 |
| `KP020` | 错误 | Partitioned 缺少 Secure（整条被拒收） |
| `KP021` | 错误 | 同名 cookie 同时存在分区与非分区形式 |
| `KP022` | 警告 | 分区 cookie 带了 Domain（作用域比分区宽） |
| `KP023` | 警告 | Partitioned 只出现在同站上下文里（分区没有实际用途） |
| `KP024` | 提示 | 跨站上下文的 cookie 没有加 Partitioned |
| `KP030` | 错误 | 共享可缓存的响应里带 Set-Cookie |
| `KP031` | 错误 | 个性化响应被共享缓存：Cookie 变了但 Vary 没列 Cookie |
| `KP032` | 警告 | 分区 cookie 落在共享缓存上（分区被缓存抹平） |
| `KP033` | 警告 | Vary: Cookie 与 s-maxage 并存 |
| `KP040` | 提示 | 顶层站点无法判定（弃权） |
| `KP041` | 提示 | 没有任何主键出现两次，键健全性整体不可判（弃权） |
| `KP042` | 提示 | 响应缺失，无法参与键判定（弃权） |
| `KP043` | 提示 | 两套键实现结论不一致（弃权） |

### 为什么分段是 1/20/30/40

- **KP001–KP019 缓存键**：只跟 `Vary` 与 URL 规范化有关。
- **KP020–KP029 分区键**：只跟 CHIPS 有关。
- **KP030–KP039 交点**：两把键同时出错才成立的形态。
- **KP040–KP049 证据层**：这四条都是"判不出来"，它们进 `ABSTAIN_CODES`，会让退出码变成 3。

分段不是组织方式，是**判据的层次**：如果一条规则说不清自己属于哪一段，它大概说不清自己在判什么。

## 三值结论

| 值 | 含义 | 怎么来的 |
|---|---|---|
| `refuted` | 被证伪 | 观测到一对请求：键相同、响应不同 |
| `proven` | 未观测到反例 | 至少有一组"响应不同且被键覆盖"的见证，且没有碰撞 |
| `unknown` | 不可判 | 没有可比对象 / 响应全相同 / 两套实现不一致 / Vary 声明不一致 |
| `none` | 不适用 | 只有分区键会用：录制里没有分区 cookie |

`none` 与 `unknown` 必须分开：前者是"这一维不存在"，后者是"这一维存在但我判不出来"。把它们合并，读者就无法区分"没查"和"查了没结论"。

## 退出码

| 码 | 含义 |
|---|---|
| `0` | 干净，或只有提示 |
| `1` | 有 error 或 warning |
| `2` | 用法错误、文件读不了、JSON 不合法 |
| `3` | 证据不足（弃权） |

**每个输出都以「退出码 N」结尾**，且 N 就是进程真实退出码 —— 屏幕上能读到的那一行，和 `$?` 是同一个数。

`keys` 与 `vary` 是描述型命令，恒退 0：它们打印的是事实，不继承推断型结论。

## 输入格式

两种都收。**简化格式**（手写方便）：

```json
{
  "entries": [
    {
      "method": "GET",
      "url": "https://app.example.com/api/items",
      "headers": { "accept-language": "en-US" },
      "response": {
        "status": 200,
        "headers": { "vary": "accept-language", "cache-control": "s-maxage=60" }
      },
      "body": "{\"items\":[1]}"
    }
  ]
}
```

**HAR**：直接喂 `{"log":{"entries":[...]}}`，从 `request.headers` / `response.headers` / `response.content.text` 取值。

`body` 只用来算一个 32 位 FNV-1a 指纹，判断"两次响应是不是同一份内容"。没有 `body` 时不参与内容比较（不会因此判成"相同"）。

## 设计取舍

**一个组只报一个见证对。** 三条同主键的响应有 3 对，五条有 10 对。报全部会让输出变成 N² 条，而读者只需要一个能复现的例子；剩下的数量在「共 N 对可比」里。

**响应指纹排除易变头。** `date`、`age`、`via`、`server`、`x-cache`、`cf-ray` 不算进内容指纹 —— 否则同一份内容会因为请求时间不同而被判成"响应不同"，造出一堆假碰撞。`etag`、`last-modified`、`location`、`set-cookie` 必须算，它们改变的是语义。

**缺失的请求头与"存在但为空"必须分开。** `Vary: Accept-Encoding` 下，一个请求没带这个头、另一个带了空值，缓存必须把它们当两个变体（RFC 9111 §4.1）。实现里用一个 `\u0000absent` 哨兵区分，不是靠 `?? ''`。

**`Vary: *` 覆盖一切，但不是因为它区分了。** 它表示这条响应不能被任何其他请求复用，所以永远不会被拿去服务别人。判定为"覆盖"，理由是"不可复用"而不是"区分"。

**互证只覆盖主键。** 见下节。

## 两套键实现与互证边界

主键（URL 规范化）有两套独立实现：

| | 机制 |
|---|---|
| 主实现 `src/url.mjs` | 正则切分 + 手写 RFC 3986 §5.2.4 点段消解 + 手工去默认端口 |
| 第二实现 `src/altkey.mjs` | 整个交给 WHATWG `new URL()` 的序列化器 |

两侧同时错的可能性很低，所以不一致本身有信息量。**不一致时发 `KP043` 并让缓存键判成 `unknown`** —— 不挑一个"看起来对"的继续跑。

边界必须说清：**次键（`Vary` 字段）不在互证范围内。** 两侧都从同一份"字段名小写、去重、保序"的约定出发，算出同样的字符串是构造出来的，不是独立算出来的 —— 拿它当互证只会得到一个永远绿灯的检查器。

已知分歧：WHATWG 序列化器会把空格与 `<>"{}|\^\`` 百分号编码，主实现保留原样。`examples/url-space.json` 就是这个分歧的见证，它让 `KP043` 成为一条**能被录制触发**的规则，而不是只在变异里存在。

## 门禁

四道，全部可执行：

| 命令 | 判什么 |
|---|---|
| `npm test` | 71 个用例，含 CLI 端到端（每条子命令一个 `spawnSync`，断言到输出那一行） |
| `npm run sync` | 16 项对账：规则表 ↔ 发射点 ↔ 见证实跑 ↔ 导出 ↔ 版本号，只输出一个问题列表 |
| `npm run mutate` | 12 个变异，每个都必须红在**预期那一行**，且恢复后逐字节核对源码 |
| `npm run demo` | 8 个场景，18 项断言，全部落到枚举值与具体 code 列表 |

README 里每个 `console` 块都会被实跑并逐字节比对，退出码只从最后一行读。这条不在上表里 —— 它是"文档不许自己证明自己"的那道闸，命令名不出现在文档里。

## 目录

```
bin/keyproof.mjs      CLI 薄壳，只用 process.exitCode
src/text.mjs          终端列宽（CJK 占两列）
src/url.mjs           URL 拆分与三级键（raw / loose / decoded）
src/vary.mjs          Vary 与 Cache-Control 解析、可缓存性、矛盾检测
src/site.mjs          eTLD+1 与顶层站点推断（三值）
src/cookie.mjs        Set-Cookie 最小解析（只取分区键三输入）
src/input.mjs         录制归一化（HAR / 简化格式）
src/keys.mjs          两把键的定义与"覆盖"判据
src/observe.mjs       按主键分组，找碰撞与覆盖的见证对
src/chips.mjs         分区键判据
src/altkey.mjs        第二实现（WHATWG 序列化器）
src/crosscheck.mjs    互证（只比主键）
src/analyze.mjs       主流程：发射规则、算三值
src/verdict.mjs       五档 verdict 与退出码
src/report.mjs        排版（列宽从内容算）
src/cli.mjs           参数 → 命令 → 渲染
src/rules.mjs         规则表（唯一真源）
examples/*.json       24 个见证 fixture，每条规则一个
scripts/*.mjs         四道门禁
```

## 许可

MIT
