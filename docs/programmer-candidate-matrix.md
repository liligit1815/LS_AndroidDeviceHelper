# 9008 Programmer 候选矩阵

本矩阵由应用内置 `tool/programmers` 文件及 35 机型目录自动生成。平台字符串与证书 HW_ID 仅作为审计候选证据，不会自动转化为 Firehose 放行规则。QIL 从 USB 硬件 ID 取得的 EDL Chip ID 必须配置为 `firehoseMatch.edlChipIds`；Sahara/Firehose 返回的 Chip/MSM ID 必须配置为 `firehoseMatch.chipIds`，两者禁止混用。运行时按 HWID/Board ID、Firehose Chip/MSM ID、EDL Chip ID加Firehose存储类型复核的顺序放行；更高优先级事实不匹配时不得回退。不得通过目录名或营销机型名称推断硬件身份。

| 机型 | SoC（目录声明） | 存储 | Programmer | 文件内平台证据 | 证书 HW_ID 候选 | 运行时规则 | 验证状态 |
|---|---|---|---|---|---|---|---|
| NP01J | Snapdragon 8+ | UFS | NP01J/devprg | variant:SocPalimaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NP02J | Snapdragon 8 Gen 2 | UFS | NP02J/devprg | variant:SocKailuaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NP03J | Snapdragon 8 Gen 3 | UFS | NP03J/devprg | variant:SocLanaiLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NP05J | Snapdragon 8 Elite | UFS | NP05J/devprg | variant:SocPakalaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX563J | Snapdragon 835 | UFS | NX563J/devprg | variant:Msm8998LA；variant:RAGAANAAA；pkg:Msm8998Pkg | 3002000000010000；3002000000040000 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX606J | Snapdragon 845 | UFS | NX606J/devprg | variant:SDM845LA；variant:WAXAANAAA | 6000000000010000；6000000000040000 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX609J | Snapdragon 835 | UFS | NX609J/devprg | variant:Msm8998LA；variant:RAGAANAAA；pkg:Msm8998Pkg | 3002000000010000；3002000000040000 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX616J | Snapdragon 845 | UFS | NX616J/devprg | variant:SDM845LA；variant:WAXAANAAA | 6000000000010000；6000000000040000 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX619J | Snapdragon 845 | UFS | NX619J/devprg | 未从文件提取到可读平台字符串 | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集；特殊文件头 |
| NX629J | Snapdragon 855 | UFS | NX629J/devprg | variant:SDM855LA；variant:YAQAANAAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX651J | Snapdragon 765G | UFS | NX651J/devprg | variant:JAFAANAAA；variant:SaipanPkgLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX659J | Snapdragon 865 | UFS | NX659J/devprg | variant:DARAANAAA；variant:Soc8250LAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX669J | Snapdragon 888 | UFS | NX669J/devprg | variant:LAVAANAAA；variant:SocLahainaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX679J | Snapdragon 8 Gen 1 | UFS | NX679J/devprg | variant:SocWaipioLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX679S | Snapdragon 8+ | UFS | NX679S/devprg | variant:SocPalimaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX701J | Snapdragon 8 Gen 1 | UFS | NX701J/devprg | variant:SocWaipioLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX709S | Snapdragon 8+ | UFS | NX709S/devprg | variant:SocPalimaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX729J | Snapdragon 8 Gen 2 | UFS | NX729J/devprg | variant:SocKailuaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX737J | Snapdragon 8 Elite | UFS | NX737J/devprg | variant:SocPakalaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX741J | Snapdragon 8 Elite Gen 5 | UFS | NX741J/devprg/qsahara_device_programmer.xml | chipset:kaanapali；variant:kaanapali；variant:SocKaanapaliLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX779J | Snapdragon 8 Gen 3 | UFS | NX779J/devprg | variant:SocLanaiLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX789J | Snapdragon 8 Elite | UFS | NX789J/devprg | variant:SocPakalaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| NX809J | SM8850 | UFS | NX809J/devprg/qsahara_device_programmer.xml | chipset:kaanapali；variant:kaanapali；variant:SocKaanapaliLAA | 无可读值 | EDL Chip ID=0x046A | 已配置运行时硬件匹配规则 |
| P636A01 | Snapdragon 660 | eMMC | P636A01/devprg | variant:KAJAANAAA；variant:Sdm660LA；pkg:Sdm660Pkg | 3006000000010000；3006000000040000 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| P725A12 | Snapdragon 765G | UFS | P725A12/devprg | variant:JAFAANAAA；variant:SaipanPkgLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| P768A02 | Snapdragon 768G | UFS | P768A02/devprg | variant:JAFAANAAA；variant:SaipanPkgLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| P845A02 | Snapdragon 845 | UFS | P845A02/devprg | variant:SDM845LA；variant:WAXAANAAA | 6000000000010000；6000000000040000 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| P855A01 | Snapdragon 855 | UFS | P855A01/devprg | variant:SDM855LA；variant:YAQAANAAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| P855A23 | Snapdragon 855 | UFS | P855A23/devprg | variant:SDM855LA；variant:YAQAANAAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| P865A02 | Snapdragon 865 | UFS | P865A02/devprg | variant:DARAANAAA；variant:Soc8250LAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| P870A01 | Snapdragon 870 | UFS | P870A01/devprg | variant:DARAANAAA；variant:Soc8250LAB | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| P875A02 | Snapdragon 888 | UFS | P875A02/devprg | variant:LAVAANAAA；variant:SocLahainaLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| PQ83A01 | Snapdragon 8 Gen 3 | UFS | PQ83A01/devprg | variant:SocLanaiLAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| TP1803 | Snapdragon 855 | UFS | TP1803/devprg | variant:SDM855LA；variant:YAQAANAAA | 无可读值 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |
| AILSA_II | Snapdragon 820 | UFS | ailsa_ii/devprg | variant:M8996LAB；pkg:Msm8996Pkg | 009470E100040000 | 待实机采集 | Programmer 旧版实测可用；运行时硬件值待采集 |

## 状态口径

- `已配置运行时硬件匹配规则`：配置中存在命名空间明确、可与QIL枚举或Sahara/Firehose返回值精确比较的硬件值；EDL Chip ID 单独匹配时还必须由同一次Firehose会话返回一致存储类型，且仍需按指定实机矩阵完成三次连续验收。
- `Programmer 旧版实测可用；运行时硬件值待采集`：仅证明内置 Programmer 曾在旧版工具中实测可用，不等同于已取得当前 QIL 的硬件复核值。
- 证书 HW_ID、`IMAGE_VARIANT_STRING`、QcomPkg 路径和 Sahara XML `chipset` 均保留来源证据，但不会单独授权任何 9008 读写。
