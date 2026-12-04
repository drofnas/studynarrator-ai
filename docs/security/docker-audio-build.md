# Docker audio build applicability

Reviewed 2026-09-14; renewed 2026-10-27; re-reviewed 2026-12-04. Assessment
expires 2027-01-03 UTC.

## Runtime change

The Docker image uses the official Debian 13 Distroless Node 24 runtime, pinned
by image-index digest. The application build still uses the existing Node 24
Debian builder. The runtime digest was updated on 2026-12-04 to the Debian 13.8
Distroless image (Node 24.23.0); local development continues to use the repository's pinned Node 24.19.0/npm 11.19.0.

[Distroless](https://github.com/GoogleContainerTools/distroless) supplies the
runtime libraries and certificate store without a shell or package manager.
The Dockerfile adds FFmpeg/FFprobe, their required audio libraries, and Tini.
The existing non-root UID/GID, read-only filesystem, loopback publication,
capability restrictions, and persistent `/data` volume remain applicable.

The FFmpeg build uses Debian source version `7:7.1.5-0+deb13u1`, including its
distribution patches. APT verifies the signed repository index and source
checksums; the build additionally pins the source descriptor SHA-256 to
`9ed2ed34cbe7f056eeebbe9045c5e2d15e41b5b053fe7c8ba6979a0b6fb081ce`.
The [build script](../../deploy/docker/build-audio.sh) is the reproducible source
and configuration recipe. It dynamically links LGPL FFmpeg and LAME libraries;
their licenses, source descriptor, configuration, and object inventory ship
under `/usr/share/studynarrator/audio/`.

The build enables WAV/MP3 inputs, generated concat lists, PCM/MP3 audio decoding,
PCM/LAME encoding, the application's audio filters, and file/pipe access.
FFmpeg enables some internal video transform filters as command-line program
dependencies, but this build has no video decoders or video input formats.
Network protocols, XML, RIST, device capture, and automatic external-library
detection are disabled. Speaches HTTP/HTTPS access remains in the application.

## Runtime security updates

Debian fixed CVE-2026-107494 and CVE-2026-124709 in `libssl3t64`
`3.5.10-1~deb13u1` (trixie-security), but the newest Distroless runtime
inspected on 2026-12-04 still ships `3.5.9-1~deb13u1`. The
[security update script](../../deploy/docker/build-security-updates.sh) installs
the files of that exact Debian package over the runtime and replaces its
Distroless package record, so scanners see the installed version. APT verifies
the signed trixie-security index. Remove the entry once the pinned runtime ships
that version or newer.

## Upstream backport

CVE-2026-135722 is a heap overflow in `libavformat/wavenc.c` (WAV muxer peak
envelope writing with zero channels). The WAV muxer is compiled in and used, so
code absence cannot apply. The build applies FFmpeg's own release/7.1 backport,
commit `1d5f1fce412ca5260f5e3a85343540d34879052b` (cherry-picked from
`0b1c279b62af82e422e3fc21ba6cc2fc3154dc76`, released in FFmpeg 7.1.6), from
[`deploy/docker/patches/`](../../deploy/docker/patches/CVE-2026-135722-wavenc.patch).
The build checks its SHA-256
`d8915e13f7ba7f2efdbf0a8e78e845b821f2e96711a417b5e146d7c1f4775e25` before
applying it and ships the patch with the corresponding source. Trivy matches by
package version and keeps reporting the finding; the verifier records it as
`fixed` only when the image carries that exact patch, the WAV muxer is enabled,
and `wavenc.o` is in the build inventory. Drop the patch when the Debian source
version includes the fix.

This replaces the broad Debian FFmpeg binary dependency tree. The image no
longer contains libxml2, cJSON, TIFF, Expat, libsndfile, util-linux, ncurses, ACL,
systemd libraries, PCRE2, gzip, or system SQLite. Native application SQLite
remains embedded in `better-sqlite3`; the inspected runtime reports 3.53.4.
The five previously fixable highs disappear with their unused OS packages.
The cJSON exceptions are removed because that library is absent.

## Findings retained and assessed

The custom FFmpeg build and copied LAME/Tini packages remain in Debian package
metadata and the CycloneDX inventory. Trivy still reports FFmpeg's source-package
CVEs. No severity is changed and no raw finding is suppressed.

The following individual CVEs concern components not compiled into this build.
CVE-2026-135736 is rated critical; it is accepted only with the same code-absence
proof, and every finding must keep its reviewed severity.
The source references are the official Debian security records and the affected
paths in the authenticated FFmpeg source. The assessment checks the corresponding
disabled configuration symbol and absence of the object in the build inventory.

| CVE                                                                        | Excluded component      | Absent object                    |
| -------------------------------------------------------------------------- | ----------------------- | -------------------------------- |
| [2026-58049](https://security-tracker.debian.org/tracker/CVE-2026-58049)   | RASC video decoder      | `libavcodec/rasc.o`              |
| [2026-64830](https://security-tracker.debian.org/tracker/CVE-2026-64830)   | VobSub demuxer          | `libavformat/mpeg.o`             |
| [2026-64832](https://security-tracker.debian.org/tracker/CVE-2026-64832)   | NVDEC hardware decoding | `libavcodec/nvdec.o`             |
| [2026-64833](https://security-tracker.debian.org/tracker/CVE-2026-64833)   | S/PDIF muxer            | `libavformat/spdifenc.o`         |
| [2026-64834](https://security-tracker.debian.org/tracker/CVE-2026-64834)   | RTP/ASF input           | `libavformat/rtpdec_asf.o`       |
| [2026-64835](https://security-tracker.debian.org/tracker/CVE-2026-64835)   | ADX decoder             | `libavcodec/adxdec.o`            |
| [2026-66036](https://security-tracker.debian.org/tracker/CVE-2026-66036)   | HQDN3D video filter     | `libavfilter/vf_hqdn3d.o`        |
| [2026-66039](https://security-tracker.debian.org/tracker/CVE-2026-66039)   | MACE6 decoder           | `libavcodec/mace.o`              |
| [2026-66040](https://security-tracker.debian.org/tracker/CVE-2026-66040)   | PNG/APNG encoding       | `libavcodec/pngenc.o`            |
| [2026-66041](https://security-tracker.debian.org/tracker/CVE-2026-66041)   | QR video filter         | `libavfilter/vf_quirc.o`         |
| [2026-70628](https://security-tracker.debian.org/tracker/CVE-2026-70628)   | DVB subtitle parser     | `libavcodec/dvbsub_parser.o`     |
| [2026-70632](https://security-tracker.debian.org/tracker/CVE-2026-70632)   | CFHD decoder            | `libavcodec/cfhd.o`              |
| [2026-75141](https://security-tracker.debian.org/tracker/CVE-2026-75141)   | HEVC hvcC (ISO) writer  | `libavformat/hevc.o`             |
| [2026-125201](https://security-tracker.debian.org/tracker/CVE-2026-125201) | Vulkan AV1 hwaccel      | `libavcodec/vulkan_av1.o`        |
| [2026-125202](https://security-tracker.debian.org/tracker/CVE-2026-125202) | VAAPI HEVC hwaccel      | `libavcodec/vaapi_hevc.o`        |
| [2026-125203](https://security-tracker.debian.org/tracker/CVE-2026-125203) | Cook decoder            | `libavcodec/cook.o`              |
| [2026-125204](https://security-tracker.debian.org/tracker/CVE-2026-125204) | libwebp encoder         | `libavcodec/libwebpenc_common.o` |
| [2026-125209](https://security-tracker.debian.org/tracker/CVE-2026-125209) | DVD subtitle encoder    | `libavcodec/dvdsubenc.o`         |
| [2026-125212](https://security-tracker.debian.org/tracker/CVE-2026-125212) | VideoToolbox encoders   | `libavcodec/videotoolboxenc.o`   |
| [2026-125213](https://security-tracker.debian.org/tracker/CVE-2026-125213) | PSD decoder             | `libavcodec/psd.o`               |
| [2026-125214](https://security-tracker.debian.org/tracker/CVE-2026-125214) | Blu-ray PCM decoder     | `libavcodec/pcm-bluray.o`        |
| [2026-125229](https://security-tracker.debian.org/tracker/CVE-2026-125229) | Huffyuv encoder         | `libavcodec/huffyuvenc.o`        |
| [2026-125233](https://security-tracker.debian.org/tracker/CVE-2026-125233) | DVB subtitle encoder    | `libavcodec/dvbsubenc.o`         |
| [2026-125244](https://security-tracker.debian.org/tracker/CVE-2026-125244) | VVC decoder             | `libavcodec/vvc/ps.o`            |
| [2026-125250](https://security-tracker.debian.org/tracker/CVE-2026-125250) | GIF encoder             | `libavcodec/gif.o`               |
| [2026-125259](https://security-tracker.debian.org/tracker/CVE-2026-125259) | ProRes (Kostya) encoder | `libavcodec/proresenc_kostya.o`  |
| [2026-125262](https://security-tracker.debian.org/tracker/CVE-2026-125262) | LCEVC decoding          | `libavcodec/lcevcdec.o`          |
| [2026-125267](https://security-tracker.debian.org/tracker/CVE-2026-125267) | APAC decoder            | `libavcodec/apac.o`              |
| [2026-135706](https://security-tracker.debian.org/tracker/CVE-2026-135706) | libmodplug demuxer      | `libavformat/libmodplug.o`       |
| [2026-135709](https://security-tracker.debian.org/tracker/CVE-2026-135709) | Ogg muxer               | `libavformat/oggenc.o`           |
| [2026-135723](https://security-tracker.debian.org/tracker/CVE-2026-135723) | IMF demuxer             | `libavformat/imf_cpl.o`          |
| [2026-135725](https://security-tracker.debian.org/tracker/CVE-2026-135725) | RTMP protocol           | `libavformat/rtmppkt.o`          |
| [2026-135734](https://security-tracker.debian.org/tracker/CVE-2026-135734) | Deflicker video filter  | `libavfilter/vf_deflicker.o`     |
| [2026-135736](https://security-tracker.debian.org/tracker/CVE-2026-135736) | Deband video filter     | `libavfilter/vf_deband.o`        |
| [2026-135737](https://security-tracker.debian.org/tracker/CVE-2026-135737) | Tmidequalizer filter    | `libavfilter/vf_tmidequalizer.o` |
| [2026-135738](https://security-tracker.debian.org/tracker/CVE-2026-135738) | Signalstats filter      | `libavfilter/vf_signalstats.o`   |
| [2026-135739](https://security-tracker.debian.org/tracker/CVE-2026-135739) | Scale video filter      | `libavfilter/vf_scale.o`         |
| [2026-135740](https://security-tracker.debian.org/tracker/CVE-2026-135740) | Readeia608 filter       | `libavfilter/vf_readeia608.o`    |
| [2026-135742](https://security-tracker.debian.org/tracker/CVE-2026-135742) | ZMQ filters             | `libavfilter/f_zmq.o`            |
| [2026-135743](https://security-tracker.debian.org/tracker/CVE-2026-135743) | Dynaudnorm audio filter | `libavfilter/af_dynaudnorm.o`    |
| [2026-137907](https://security-tracker.debian.org/tracker/CVE-2026-137907) | Boxblur video filter    | `libavfilter/vf_boxblur.o`       |
| [2026-75142](https://security-tracker.debian.org/tracker/CVE-2026-75142)   | MPEG-PS muxing          | `libavformat/mpegenc.o`          |
| [2026-75143](https://security-tracker.debian.org/tracker/CVE-2026-75143)   | RIST protocol           | `libavformat/librist.o`          |
| [2026-75144](https://security-tracker.debian.org/tracker/CVE-2026-75144)   | VC-2 RTP packetizer     | `libavformat/rtpenc_vc2hq.o`     |
| [2026-75146](https://security-tracker.debian.org/tracker/CVE-2026-75146)   | DASH demuxer            | `libavformat/dashdec.o`          |

The verifier collects evidence inside the exact scanned image without network
access, elevated capabilities, a writable root filesystem, or host/user mounts.
It checks FFmpeg/FFprobe, Tini, all five FFmpeg libraries, and LAME against their
build SHA-256 values and follows the runtime library symlinks. The assessment
binds the source descriptor, build configuration, package/version, architecture,
binary checksums, raw report, and SBOM to the image ID.

This relies on the reviewed build recipe and authenticated source; it is not an
independent reverse-engineering proof of arbitrary binaries. Never apply it to
an unreviewed replacement build. New findings, an available fix, changed source,
enabled affected code, missing evidence, or expiry fail verification. Other
critical/high findings retain the existing blocking policy.

The historical low-risk decision for CVE-2026-70632 still applies to the owner's
trusted native local-use scenario. This Docker build instead receives a scoped
`not_affected` assessment because CFHD code is absent. This does not assess
host-installed FFmpeg or certify a CVE-free Electron distribution.

## Renewal record

2026-10-27: Debian's security tracker still lists all 16 CVEs as vulnerable in
trixie `7:7.1.5-0+deb13u1` with no fixed trixie version, and no newer trixie
FFmpeg source exists. The package version and source descriptor are unchanged,
and no CVE was added. The verifier re-collects the object-absence evidence from
the rebuilt image on every run.

2026-12-04: The assessment had expired and the scope had grown. A new Trivy
0.74.0 scan of the arm64 image added 30 FFmpeg findings (one critical) and four
fixable runtime findings (OpenSSL, zstd, zlib). Debian's tracker lists every
FFmpeg finding as vulnerable (postponed) in trixie with no newer trixie source.
For each new FFmpeg CVE the affected file was confirmed in the authenticated
7.1.5 source, its configuration symbol is 0, and its object is absent from a
build with the recipe's configuration. CVE-2026-135722 affects compiled code and
is fixed by the upstream backport above. zstd and zlib are fixed by the newer
runtime digest; OpenSSL by the runtime security update.

## Update and validation

Check Debian security records and upstream FFmpeg release notes before changing
the runtime digest, source version/hash, features, or assessment. A newer version
alone does not prove a fix. Renew assessments from source and current scan
evidence; never extend their date automatically.

Run the focused Docker policy tests and `npm run verify`. Confirm raw scan/SBOM
inventory, startup, WAV synthesis, normalization, concatenation, MP3 encoding,
metadata rewriting, waveform extraction, browser workflows, volume persistence,
and cleanup. Compare deterministic audio outputs and timings against the previous
image. Store generated evidence under `.tmp/verify-docker/` and record actual
results in the R27a story report before declaring completion.

The 2026-12-04 arm64 image scan contains 17 Debian packages and 119 npm
packages. Its only high/critical findings are the 46 FFmpeg findings above (one
critical, code absent), assessed as 45 `not_affected` and 1 `fixed`. This is a dated
high/critical scan result, not a guarantee of zero CVEs at every severity or in
every bundled component. Full acceptance and architecture-specific evidence are
recorded in the [R27a story report](../implement-prd-stories/r27a-render-activity.md).
