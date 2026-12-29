# Sources of the Hermes image

Live builds on `ghcr.io/azaris-ai/hermes:v1.1.1-community.2`. Azaris LLC publishes that image. It is Hermes Agent v1.1.1 by Nous Research (MIT) with changes by Azaris, together with the programs and libraries Hermes needs. Each part keeps its own license, and the Commons Clause applies to none of them.

Some parts are under the GPL or LGPL, which give you a right to their source. This is where to find it for exactly the versions in the image. If a link stops working, or you want the source from us, write to [Azaris LLC](mailto:azaris@azaris.ai). We send it at no charge.

| Part | License | Source |
| --- | --- | --- |
| FFmpeg 9.0.1-11-ge47273f4d9 (`ffmpeg`, `ffprobe`), a static build with x264, x265 and others | GPL-3.0 | [FFmpeg](https://github.com/FFmpeg/FFmpeg/tree/e47273f4d9), [build scripts with every library’s source](https://github.com/BtbN/FFmpeg-Builds) |
| PyAV 18.1.1, with FFmpeg, x264 and x265 | BSD, its libraries GPL and LGPL | [PyAV](https://github.com/PyAV-Org/PyAV/tree/v18.1.1), [build scripts of its libraries](https://github.com/PyAV-Org/pyav-ffmpeg) |
| eSpeak NG, inside `sherpa_onnx` 1.13.8 | GPL-3.0 | [eSpeak NG](https://github.com/csukuangfj/espeak-ng/tree/ed530aa113046142eb5115cf2fc9157854d0ffe1), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/tree/v1.13.8) (Apache-2.0) |
| `piper_tts` 1.9.1, with eSpeak NG | GPL-3.0 | [Package source](https://pypi.org/project/piper-tts/1.9.1/#files), [project](https://github.com/OHF-voice/piper1-gpl) |
| `pilk` 0.2.4 | GPL-3.0 | [Package source](https://pypi.org/project/pilk/0.2.4/#files) |
| `python_telegram_bot` 22.8 | LGPL-3.0 | [Package source](https://pypi.org/project/python-telegram-bot/22.8/#files) |
| `edge_tts` 7.4.2 | LGPL-3.0 and MIT | [Package source](https://pypi.org/project/edge-tts/7.4.2/#files) |
| `bidict`, `certifi`, `mautrix`, `pathspec`, `tqdm` | MPL-2.0 | Installed as source, under `/opt/hermes/.venv` |
| Debian 13 packages | Each its own, many GPL | [Debian snapshot of October 20, 2026](https://snapshot.debian.org/archive/debian/20261020T213255Z/) and [its security updates](https://snapshot.debian.org/archive/debian-security/20261020T213255Z/) |

The license texts are in the image: under `/usr/share/doc` for Debian packages, in `/opt/hermes/tools/ffmpeg-*/LICENSE.txt`, and in each Python package’s `dist-info` folder.

To list the Debian source packages and their versions, or every Python package:

```sh
docker run --rm --entrypoint dpkg-query ghcr.io/azaris-ai/hermes:v1.1.1-community.2 -W -f '${source:Package} ${source:Version}\n'
docker run --rm --entrypoint ls ghcr.io/azaris-ai/hermes:v1.1.1-community.2 /opt/hermes/.venv/lib/python3.14/site-packages
```

Live adds more when it builds on your computer: see section 2 of the [third-party notices](../THIRD_PARTY_NOTICES.md). Azaris does not publish a built Live image.
