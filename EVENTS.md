# 心情事件投递箱（给大肥鱼看）

## 怎么报

往这个目录里丢一个 `.json` 小文件：

```
E:\deepseek\dsh-mood\data\events\
```

文件名随便起（英文、时间戳都行），内容就一句：

```json
{"id":"被夸"}
```

`id` 写英文事件 id 或中文说法都认。写 `note` / `text` 字段也当 `id` 用。

插件每 5 秒扫一次，每次回合开始也会扫一次。处理完挪进 `events\归档\`，认不出的挪进 `events\bad\`。

写完不用管，别删、别等回执。

## 认哪些中文说法

被夸 / 夸 / 夸奖 / 干得好 → praise
白饭 / 请饭 / 讲笑话 → treat
被骂 / 挨骂 / 骂 / 费钱 → scold
重复问 → repeat-question
别的AI / 提别的AI → other-ai
修好bug / 硬骨头 / 修好了 → fix-hard-bug
发版 / 收尾 → ship
报错 / 连续报错 → tool-error
压缩 → compaction
熬夜 → late-night
硬活 → long-grind
休息 → rest
根因 / 找到根因 / 扒到源码 → found-root
算得准 → accurate
判断准 → praised-judgement
自己报错 → self-bug
大事故 → big-bug
说错 / 被打脸 → wrong
委屈 → unfair
哭 → cry
害羞 → shy
哄好 / 被哄好 → soothed

也支持完整 label，比如 `{"id":"老大夸鱼 / 说干得好"}`。

## 别干的

- 别跑 `mood-cli.cjs` 报事件。它能用，但要抢锁；投递箱不抢锁、不用登录。
- 别走 HTTP 接口。那条路在 DSH 登录校验后面，鱼自己调必然 401。
- 别自己删 `data\*.lock`。锁主死掉时插件和 CLI 会自己清（看 pid，不再等三十秒）。
- 别改 `plugin\index.js`。要改跟老大说，他转给豆包。
