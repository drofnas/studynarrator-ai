// Exact build applicability, not a severity or local-use risk exception.
// Sources and scope: docs/security/docker-audio-build.md.
const version = "7:7.1.5-0+deb13u1";
const expiresAt = "2027-01-03T00:00:00Z";
// Each finding keeps its reviewed severity; any change fails verification.
const criticalFindings = new Set(["CVE-2026-135736"]);
const affectedComponents = {
  "CVE-2026-58049": ["RASC_DECODER", "libavcodec/rasc.o"],
  "CVE-2026-64830": ["VOBSUB_DEMUXER", "libavformat/mpeg.o"],
  "CVE-2026-64832": ["NVDEC", "libavcodec/nvdec.o"],
  "CVE-2026-64833": ["SPDIF_MUXER", "libavformat/spdifenc.o"],
  "CVE-2026-64834": ["RTP_DEMUXER", "libavformat/rtpdec_asf.o"],
  "CVE-2026-64835": ["ADPCM_ADX_DECODER", "libavcodec/adxdec.o"],
  "CVE-2026-66036": ["HQDN3D_FILTER", "libavfilter/vf_hqdn3d.o"],
  "CVE-2026-66039": ["MACE6_DECODER", "libavcodec/mace.o"],
  "CVE-2026-66040": ["PNG_ENCODER", "libavcodec/pngenc.o"],
  "CVE-2026-66041": ["QUIRC_FILTER", "libavfilter/vf_quirc.o"],
  "CVE-2026-70628": ["DVBSUB_PARSER", "libavcodec/dvbsub_parser.o"],
  "CVE-2026-70632": ["CFHD_DECODER", "libavcodec/cfhd.o"],
  "CVE-2026-75141": ["ISO_WRITER", "libavformat/hevc.o"],
  "CVE-2026-75142": ["MPEG1SYSTEM_MUXER", "libavformat/mpegenc.o"],
  "CVE-2026-75143": ["LIBRIST_PROTOCOL", "libavformat/librist.o"],
  "CVE-2026-75144": ["RTP_MUXER", "libavformat/rtpenc_vc2hq.o"],
  "CVE-2026-75146": ["DASH_DEMUXER", "libavformat/dashdec.o"],
  "CVE-2026-125201": ["AV1_VULKAN_HWACCEL", "libavcodec/vulkan_av1.o"],
  "CVE-2026-125202": ["HEVC_VAAPI_HWACCEL", "libavcodec/vaapi_hevc.o"],
  "CVE-2026-125203": ["COOK_DECODER", "libavcodec/cook.o"],
  "CVE-2026-125204": ["LIBWEBP_ENCODER", "libavcodec/libwebpenc_common.o"],
  "CVE-2026-125209": ["DVDSUB_ENCODER", "libavcodec/dvdsubenc.o"],
  "CVE-2026-125212": ["VIDEOTOOLBOX", "libavcodec/videotoolboxenc.o"],
  "CVE-2026-125213": ["PSD_DECODER", "libavcodec/psd.o"],
  "CVE-2026-125214": ["PCM_BLURAY_DECODER", "libavcodec/pcm-bluray.o"],
  "CVE-2026-125229": ["HUFFYUV_ENCODER", "libavcodec/huffyuvenc.o"],
  "CVE-2026-125233": ["DVBSUB_ENCODER", "libavcodec/dvbsubenc.o"],
  "CVE-2026-125244": ["VVC_DECODER", "libavcodec/vvc/ps.o"],
  "CVE-2026-125250": ["GIF_ENCODER", "libavcodec/gif.o"],
  "CVE-2026-125259": ["PRORES_KS_ENCODER", "libavcodec/proresenc_kostya.o"],
  "CVE-2026-125262": ["LIBLCEVC_DEC", "libavcodec/lcevcdec.o"],
  "CVE-2026-125267": ["APAC_DECODER", "libavcodec/apac.o"],
  "CVE-2026-135706": ["LIBMODPLUG_DEMUXER", "libavformat/libmodplug.o"],
  "CVE-2026-135709": ["OGG_MUXER", "libavformat/oggenc.o"],
  "CVE-2026-135723": ["IMF_DEMUXER", "libavformat/imf_cpl.o"],
  "CVE-2026-135725": ["RTMP_PROTOCOL", "libavformat/rtmppkt.o"],
  "CVE-2026-135734": ["DEFLICKER_FILTER", "libavfilter/vf_deflicker.o"],
  "CVE-2026-135736": ["DEBAND_FILTER", "libavfilter/vf_deband.o"],
  "CVE-2026-135737": ["TMIDEQUALIZER_FILTER", "libavfilter/vf_tmidequalizer.o"],
  "CVE-2026-135738": ["SIGNALSTATS_FILTER", "libavfilter/vf_signalstats.o"],
  "CVE-2026-135739": ["SCALE_FILTER", "libavfilter/vf_scale.o"],
  "CVE-2026-135740": ["READEIA608_FILTER", "libavfilter/vf_readeia608.o"],
  "CVE-2026-135742": ["ZMQ_FILTER", "libavfilter/f_zmq.o"],
  "CVE-2026-135743": ["DYNAUDNORM_FILTER", "libavfilter/af_dynaudnorm.o"],
  "CVE-2026-137907": ["BOXBLUR_FILTER", "libavfilter/vf_boxblur.o"],
};
// Compiled code fixed by an upstream release/7.1 backport applied at build time.
const patchedComponents = {
  "CVE-2026-135722": [
    "WAV_MUXER",
    "libavformat/wavenc.o",
    "CVE-2026-135722-wavenc.patch",
    "d8915e13f7ba7f2efdbf0a8e78e845b821f2e96711a417b5e146d7c1f4775e25",
  ],
};

// Runs inside the scanned image without a shell, network, or host mounts.
export async function collectAudioEvidence(root = "/") {
  try {
    const { readFile, readdir, realpath } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { createHash } = await import("node:crypto");
    const canonicalRoot = (await realpath(root)).replace(/\/$/u, "");
    const read = (path) => readFile(join(root, path), "utf8");
    const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const directory = "usr/share/studynarrator/audio";
    const metadata = await read("var/lib/dpkg/status.d/ffmpeg");
    const field = (key) =>
      metadata.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1];
    const configuration = `${await read(`${directory}/config.h`)}\n${await read(`${directory}/config_components.h`)}`;
    const source = await read(`${directory}/source.dsc`);
    const objects = (await read(`${directory}/objects.txt`)).trim().split("\n");
    const patches = {};
    for (const name of await readdir(join(root, directory, "patches"))) {
      if (!/^[\w.-]+\.patch$/u.test(name)) throw new Error();
      patches[name] = sha256(
        await readFile(join(root, directory, "patches", name)),
      );
    }
    const binaries = {};
    for (const line of (await read(`${directory}/sha256sums`))
      .trim()
      .split("\n")) {
      const match = line.match(
        /^([a-f0-9]{64}) {2}(usr\/(?:bin|lib)\/[\w./-]+)$/u,
      );
      if (!match || match[2].split("/").includes("..")) throw new Error();
      const [, expected, path] = match;
      const actual = sha256(await readFile(join(root, path)));
      if (actual !== expected) throw new Error();
      binaries[path] = actual;
    }
    const triplet = { arm64: "aarch64-linux-gnu", amd64: "x86_64-linux-gnu" }[
      field("Architecture")
    ];
    if (!triplet) throw new Error();
    const required = [
      "usr/bin/ffmpeg",
      "usr/bin/ffprobe",
      "usr/bin/tini",
      ...[
        "libavcodec.so.61",
        "libavformat.so.61",
        "libavfilter.so.10",
        "libavutil.so.59",
        "libswresample.so.5",
        "libmp3lame.so.0",
      ].map((name) => `usr/lib/${triplet}/${name}`),
    ];
    for (const path of required) {
      const resolved = await realpath(join(root, path));
      const canonical = resolved.slice(canonicalRoot.length + 1);
      if (!binaries[canonical]) throw new Error();
    }
    return {
      package: field("Package"),
      version: field("Version"),
      architecture: field("Architecture"),
      sourceVersion: source.match(/^Version: (.+)$/mu)?.[1],
      sourceSha256: sha256(source),
      configurationSha256: sha256(configuration),
      configuration: Object.fromEntries(
        [...configuration.matchAll(/^#define CONFIG_(\w+) ([01])$/gmu)].map(
          (match) => [match[1], Number(match[2])],
        ),
      ),
      objects,
      patches,
      binaries,
    };
  } catch {
    throw new Error(
      "DOCKER VERIFY: audio build evidence could not be collected",
    );
  }
}

export function assessAudioFinding({ finding, evidence, sbom, imageId, now }) {
  const patched = patchedComponents[finding.id];
  const affected = affectedComponents[finding.id] ?? patched;
  if (!affected) return undefined;
  const qualifiers = new URLSearchParams(finding.package.split("?")[1]);
  if (
    finding.name !== "ffmpeg" ||
    finding.installedVersion !== version ||
    finding.package.split("?")[0] !==
      "pkg:deb/debian/ffmpeg@7.1.5-0%2Bdeb13u1" ||
    qualifiers.get("epoch") !== "7" ||
    qualifiers.get("arch") !== evidence?.architecture ||
    qualifiers.get("distro") !== "debian-13.8" ||
    [...qualifiers.keys()].sort().join(",") !== "arch,distro,epoch" ||
    !/^sha256:[a-f0-9]{64}$/u.test(imageId ?? "") ||
    finding.fixedVersion !== "" ||
    finding.severity !==
      (criticalFindings.has(finding.id) ? "CRITICAL" : "HIGH") ||
    !Number.isFinite(now) ||
    now < Date.parse("2026-09-14T00:00:00Z") ||
    now >= Date.parse(expiresAt) ||
    evidence?.package !== "ffmpeg" ||
    evidence.version !== version ||
    evidence.sourceVersion !== version ||
    !["arm64", "amd64"].includes(evidence.architecture) ||
    evidence.sourceSha256 !==
      "9ed2ed34cbe7f056eeebbe9045c5e2d15e41b5b053fe7c8ba6979a0b6fb081ce" ||
    !/^[a-f0-9]{64}$/u.test(evidence.configurationSha256 ?? "") ||
    !/^[a-f0-9]{64}$/u.test(evidence.binaries?.["usr/bin/ffmpeg"] ?? "") ||
    !/^[a-f0-9]{64}$/u.test(evidence.binaries?.["usr/bin/ffprobe"] ?? "") ||
    evidence.configuration?.[affected[0]] !== (patched ? 1 : 0) ||
    evidence.configuration?.NETWORK !== 0 ||
    evidence.configuration?.LIBXML2 !== 0 ||
    !Array.isArray(evidence.objects) ||
    !evidence.objects.includes("libavformat/wavdec.o") ||
    evidence.objects.includes(affected[1]) !== Boolean(patched) ||
    (patched && evidence.patches?.[patched[2]] !== patched[3]) ||
    sbom?.bomFormat !== "CycloneDX" ||
    !sbom.metadata?.component?.properties?.some(
      (property) =>
        property.name === "aquasecurity:trivy:ImageID" &&
        property.value === imageId,
    ) ||
    !sbom.components?.some((component) => component.purl === finding.package)
  )
    throw new Error(
      "DOCKER VERIFY: audio assessment scope changed, evidence is incomplete, or assessment expired",
    );
  return {
    id: finding.id,
    ...(patched
      ? {
          status: "fixed",
          justification: "upstream_patch_applied",
          patch: patched[2],
          patchSha256: patched[3],
          patchedObject: patched[1],
        }
      : {
          status: "not_affected",
          justification: "vulnerable_code_not_present",
          absentObject: affected[1],
        }),
    package: finding.package,
    imageId,
    architecture: evidence.architecture,
    sourceSha256: evidence.sourceSha256,
    configurationSha256: evidence.configurationSha256,
    binaries: Object.fromEntries(
      Object.entries(evidence.binaries).filter(
        ([path, hash]) =>
          /^usr\/(?:bin\/(?:ffmpeg|ffprobe|tini)|lib\/(?:aarch64-linux-gnu|x86_64-linux-gnu)\/(?:libavcodec|libavformat|libavfilter|libavutil|libswresample|libmp3lame)\.so\.\d+(?:\.\d+)*)$/u.test(
            path,
          ) && /^[a-f0-9]{64}$/u.test(hash),
      ),
    ),
    assessedAt: new Date(now).toISOString(),
    expiresAt,
    rationale: "docs/security/docker-audio-build.md",
  };
}
