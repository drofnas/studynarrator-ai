import { describe, expect, it } from "vitest";
import {
  ParseScriptInputSchema,
  ParseScriptResultSchema,
  SYSTEM_DEFAULT_SPEAKER_ID,
  containsSpeakerDirective,
  parseScript,
  transformScript,
} from "./index.js";

const validStudyGuide = `[section: Resumes and background processing]

[speaker_teacher] Today we will compare two meanings of the word {{resume|cv}}.
[pause_short]
[speaker_student] That is the document I send with a job application.
[pause_short]
[speaker_teacher] Correct. A paused job can {{resume|continue}} after a restart.
[pause_long]

[section: SQL pronunciation]

[speaker_teacher] SQL indexes can speed up database reads.
[pause_short]
[speaker_student] In this project, SQL is pronounced using the project lexicon.
`;

const invalidStudyGuide = `[speaker_1bad] This speaker name begins with a number and can be mapped later.
[section Database indexes]
[pause_short] This speech follows the pause on [pause_short] {{resume|cv the same line.
[section Database indexes]
[speaker_1bad] This annotation [speaker_teacher] is not closed: {{resume|cv
`;

describe("script parser", () => {
  it("parses a representative study guide with exact discoveries", () => {
    const result = parseScript({ source: validStudyGuide });

    expect(result.errors).toEqual([]);
    expect(result.summary).toMatchObject({
      speakerCount: 2,
      pauseIdCount: 2,
      sectionCount: 2,
      speechSegmentCount: 5,
      explicitPauseSegmentCount: 4,
      pronunciationAnnotationCount: 2,
    });
    expect(result.discoveries.speakers.map(({ id }) => id)).toEqual([
      "teacher",
      "student",
    ]);
    expect(result.discoveries.pauses.map(({ id }) => id)).toEqual([
      "pause_short",
      "pause_long",
    ]);
    expect(result.nodes.map(({ type }) => type)).toEqual([
      "section",
      "paragraphBreak",
      "speech",
      "pause",
      "speech",
      "pause",
      "speech",
      "pause",
      "paragraphBreak",
      "section",
      "paragraphBreak",
      "speech",
      "pause",
      "speech",
    ]);
    expect(ParseScriptResultSchema.parse(result)).toEqual(result);
  });

  it("returns stable errors while preserving recoverable invalid lines as speech", () => {
    const result = parseScript({ source: invalidStudyGuide });

    expect(result.errors.map(({ code, line }) => ({ code, line }))).toEqual([
      { code: "MALFORMED_SECTION_DIRECTIVE", line: 2 },
      { code: "UNCLOSED_PRONUNCIATION_ANNOTATION", line: 3 },
      { code: "MALFORMED_SECTION_DIRECTIVE", line: 4 },
      { code: "UNCLOSED_PRONUNCIATION_ANNOTATION", line: 5 },
    ]);
    expect(result.nodes.map(({ type }) => type)).toEqual([
      "speech",
      "speech",
      "pause",
      "speech",
      "pause",
      "speech",
      "speech",
      "speech",
      "speech",
    ]);
    expect(result.discoveries.speakers.map(({ id }) => id)).toEqual([
      "1bad",
      "teacher",
    ]);
    expect(
      result.errors.every(
        ({ offendingText, suggestion }) =>
          offendingText.length > 0 && suggestion.length > 0,
      ),
    ).toBe(true);
  });

  it("supports standalone, inline, multiple, and consecutive speaker directives", () => {
    const result = parseScript({
      source:
        "[speaker_teacher]\nHello.\n[speaker_student] Hi.\n[speaker_teacher]\n[speaker_student]\nStill student.",
    });
    const speech = result.nodes.filter((node) => node.type === "speech");

    expect(
      speech.map(({ speakerId, readableText }) => [speakerId, readableText]),
    ).toEqual([
      ["teacher", "Hello."],
      ["student", "Hi."],
      ["student", "Still student."],
    ]);
    expect(
      result.discoveries.speakers.map(({ id, occurrences }) => [
        id,
        occurrences.length,
      ]),
    ).toEqual([
      ["teacher", 2],
      ["student", 2],
    ]);
  });

  it("requires the speaker_ namespace and never mistakes unknown directives for speakers", () => {
    const result = parseScript({
      source:
        "[speaker_sectioned] This is a speaker.\n[section Database indexes]",
      defaultSpeakerId: "narrator",
    });
    expect(result.errors.map(({ code }) => code)).toEqual([
      "MALFORMED_SECTION_DIRECTIVE",
    ]);
    expect(result.discoveries.speakers.map(({ id }) => id)).toEqual([
      "sectioned",
    ]);
    expect(result.nodes[1]).toMatchObject({
      type: "speech",
      speakerId: "sectioned",
      readableText: "[section Database indexes]",
    });
  });

  it("warns when speaker IDs differ only by case", () => {
    const source = "[speaker_Teacher] First.\n[speaker_teacher] Second.";
    const result = parseScript({ source });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({
      code: "SPEAKER_ID_CASE_COLLISION",
      ignorePattern: "[speaker_teacher] Second.",
    });

    const ignored = parseScript({
      source,
      ignoredDiagnostics: [
        {
          code: "SPEAKER_ID_CASE_COLLISION",
          pattern: "[speaker_teacher] Second.",
        },
      ],
    });
    expect(ignored.warnings).toEqual([]);
    expect(ignored.nodes).toEqual(result.nodes);
  });

  it("parses sections, multiple pauses, consecutive pauses, and edge pauses", () => {
    const result = parseScript({
      source: "[pause_short]\n[section: Topic]\n[pause_long]\n[pause_short]",
    });
    expect(result.errors).toEqual([]);
    expect(result.nodes.map((node) => node.type)).toEqual([
      "pause",
      "section",
      "pause",
      "pause",
    ]);
    expect(result.summary).toMatchObject({
      pauseIdCount: 2,
      explicitPauseSegmentCount: 3,
      sectionCount: 1,
    });
  });

  it("collapses blank-line runs into paragraph boundaries", () => {
    const result = parseScript({
      source: "[speaker_teacher] One.\n\n  \nTwo.",
    });
    const paragraph = result.nodes.find(
      (node) => node.type === "paragraphBreak",
    );
    expect(paragraph).toMatchObject({ type: "paragraphBreak", lineCount: 2 });
    expect(result.summary.paragraphBreakCount).toBe(1);
  });

  it("returns no nodes for an empty document", () => {
    const result = parseScript({ source: "" });
    expect(result.nodes).toEqual([]);
    expect(result.summary.paragraphBreakCount).toBe(0);
  });

  it("treats escaped beginning brackets and middle brackets as readable speech", () => {
    const result = parseScript({
      source:
        "\\[not_a_speaker] spoken literally\nA sentence with [brackets] in its middle.",
      defaultSpeakerId: "narrator",
    });
    const speech = result.nodes.filter((node) => node.type === "speech");
    expect(result.errors).toEqual([]);
    expect(
      speech.map(({ rawText, readableText }) => [rawText, readableText]),
    ).toEqual([
      [
        "\\[not_a_speaker] spoken literally",
        "[not_a_speaker] spoken literally",
      ],
      [
        "A sentence with [brackets] in its middle.",
        "A sentence with [brackets] in its middle.",
      ],
    ]);
  });

  it("escapes inline bracket tokens instead of treating them as directives", () => {
    const result = parseScript({
      source: "[speaker_teacher] Keep \\[pause_short] literal.",
    });
    expect(result.nodes[0]).toMatchObject({
      readableText: "Keep [pause_short] literal.",
    });
    expect(result.summary.explicitPauseSegmentCount).toBe(0);
  });

  it("extracts annotations and preserves escaped literal annotation markup", () => {
    const result = parseScript({
      source: "[speaker_teacher] Read {{resume|cv}} and \\{{example|literal}}.",
    });
    const speech = result.nodes.find((node) => node.type === "speech");
    expect(speech).toMatchObject({
      readableText: "Read resume and {{example|literal}}.",
      annotations: [
        { displayText: "resume", senseId: "cv", rawText: "{{resume|cv}}" },
      ],
    });
    expect(result.summary.pronunciationAnnotationCount).toBe(1);
  });

  it.each([
    ["[speaker_teacher] {{|cv}}", "INVALID_PRONUNCIATION_ANNOTATION"],
    ["[speaker_teacher] {{resume|bad sense}}", "INVALID_PRONUNCIATION_SENSE"],
    [
      "[speaker_teacher] {{resume|cv|extra}}",
      "INVALID_PRONUNCIATION_ANNOTATION",
    ],
    ["[speaker_teacher] resume}}", "UNMATCHED_PRONUNCIATION_CLOSE"],
  ])(
    "diagnoses malformed pronunciation markup but retains it as literal speech in %s",
    (source, code) => {
      const result = parseScript({ source });
      expect(result.errors[0]?.code).toBe(code);
      expect(result.nodes[0]).toMatchObject({
        type: "speech",
        readableText: source.slice(source.indexOf("]") + 2),
        annotations: [],
      });
    },
  );

  it("uses the system narrator by default and honors explicit overrides", () => {
    expect(SYSTEM_DEFAULT_SPEAKER_ID).toBe("narrator");

    const systemDefault = parseScript({
      source: "Opening text.\n[speaker_teacher] Assigned.",
    });
    expect(systemDefault.errors).toEqual([]);
    expect(
      systemDefault.nodes
        .filter((node) => node.type === "speech")
        .map(({ speakerId }) => speakerId),
    ).toEqual(["narrator", "teacher"]);
    expect(systemDefault.discoveries.speakers.map(({ id }) => id)).toEqual([
      "narrator",
      "teacher",
    ]);

    const override = parseScript({
      source: "Opening text.\n[speaker_teacher] Assigned.",
      defaultSpeakerId: "host",
    });
    expect(override.errors).toEqual([]);
    expect(
      override.nodes
        .filter((node) => node.type === "speech")
        .map(({ speakerId }) => speakerId),
    ).toEqual(["host", "teacher"]);
    expect(override.discoveries.speakers.map(({ id }) => id)).toEqual([
      "host",
      "teacher",
    ]);
  });

  it("parses bare scripts with structure, annotations, and pauses under the system narrator", () => {
    const source =
      "Introduction.\n\n[section: Topic]\nRead {{resume|cv}}.\n[pause_short] Continue.";
    const result = parseScript({ source });

    expect(result.errors).toEqual([]);
    expect(result.discoveries.speakers.map(({ id }) => id)).toEqual([
      "narrator",
    ]);
    expect(
      result.nodes.map((node) =>
        node.type === "speech"
          ? `${node.speakerId}: ${node.readableText}`
          : node.type,
      ),
    ).toEqual([
      "narrator: Introduction.",
      "paragraphBreak",
      "section",
      "narrator: Read resume.",
      "pause",
      "narrator: Continue.",
    ]);
    expect(result.summary).toMatchObject({
      speakerCount: 1,
      pauseIdCount: 1,
      sectionCount: 1,
      speechSegmentCount: 3,
      pronunciationAnnotationCount: 1,
    });
  });

  it("parses hundreds of bare lines without missing-speaker diagnostics or source loss", () => {
    const source = Array.from(
      { length: 783 },
      (_, index) => `Study guide line ${String(index + 1)}.`,
    ).join("\n");
    const first = parseScript({ source });
    const second = parseScript({ source });

    expect(first).toEqual(second);
    expect(first.source).toBe(source);
    expect(first.errors).toEqual([]);
    expect(first.summary).toMatchObject({
      speakerCount: 1,
      speechSegmentCount: 783,
    });
    expect(
      first.nodes
        .filter((node) => node.type === "speech")
        .every(({ speakerId }) => speakerId === "narrator"),
    ).toBe(true);
  });

  it("preserves Unicode speech", () => {
    const result = parseScript({
      source: "[speaker_teacher] Καλημέρα 世界 — résumé.",
    });
    expect(result.nodes[0]).toMatchObject({
      readableText: "Καλημέρα 世界 — résumé.",
    });
  });

  it.each([
    ["[speaker_] text", "INVALID_SPEAKER_DIRECTIVE"],
    ["[speaker", "UNCLOSED_DIRECTIVE"],
    ["[section:]", "MALFORMED_SECTION_DIRECTIVE"],
    ["[section Topic]", "MALFORMED_SECTION_DIRECTIVE"],
  ])(
    "diagnoses malformed directive %s and keeps it as literal speech",
    (source, code) => {
      const result = parseScript({ source, defaultSpeakerId: "narrator" });
      expect(result.errors[0]?.code).toBe(code);
      expect(result.nodes[0]).toMatchObject({
        type: "speech",
        readableText: source,
      });
    },
  );

  it("accepts numeric-leading speaker names and emits inline pause speech after the pause", () => {
    const result = parseScript({
      source: "[speaker_1bad] Before.\n[pause_short] After.",
    });
    expect(result.errors).toEqual([]);
    expect(result.discoveries.speakers.map(({ id }) => id)).toEqual(["1bad"]);
    expect(
      result.nodes.map((node) =>
        node.type === "speech"
          ? `${node.speakerId}: ${node.readableText}`
          : node.type,
      ),
    ).toEqual(["1bad: Before.", "pause", "1bad: After."]);
  });

  it("recognizes pause and speaker directives anywhere in speech and carries the speaker forward", () => {
    const source = [
      "[speaker_1bad] This speaker name begins with a number and can be mapped later.",
      "[section Database indexes]",
      "[pause_short] This speech follows the pause on [pause_short] {{resume|cv the same line.",
      "[section Database indexes]",
      "[speaker_1bad] This annotation [speaker_teacher] is not closed: {{resume|cv",
      "Still the teacher.",
    ].join("\n");
    const result = parseScript({
      source,
      ignoredDiagnostics: [
        {
          code: "MALFORMED_SECTION_DIRECTIVE",
          pattern: "[section Database indexes]",
        },
        { code: "UNCLOSED_PRONUNCIATION_ANNOTATION", pattern: "{{resume|cv" },
      ],
    });

    expect(result.errors).toEqual([]);
    expect(result.nodes.map(({ type }) => type)).toEqual([
      "speech",
      "speech",
      "pause",
      "speech",
      "pause",
      "speech",
      "speech",
      "speech",
      "speech",
      "speech",
    ]);
    expect(
      result.nodes
        .filter((node) => node.type === "speech")
        .map(({ speakerId, readableText }) => [speakerId, readableText]),
    ).toEqual([
      [
        "1bad",
        "This speaker name begins with a number and can be mapped later.",
      ],
      ["1bad", "[section Database indexes]"],
      ["1bad", "This speech follows the pause on"],
      ["1bad", "{{resume|cv the same line."],
      ["1bad", "[section Database indexes]"],
      ["1bad", "This annotation"],
      ["teacher", "is not closed: {{resume|cv"],
      ["teacher", "Still the teacher."],
    ]);
    expect(result.discoveries.pauses[0]?.occurrences).toHaveLength(2);
    expect(
      result.discoveries.speakers.map(({ id, occurrences }) => [
        id,
        occurrences.length,
      ]),
    ).toEqual([
      ["1bad", 2],
      ["teacher", 1],
    ]);
  });

  it("diagnoses malformed speakers while treating unsupported pause-shaped text as speech", () => {
    const result = parseScript({
      source:
        "[speaker_teacher] Keep [speaker_bad name] and [pause_bad!] literal.",
    });
    expect(
      result.errors.map(({ code, ignorePattern }) => [code, ignorePattern]),
    ).toEqual([["INVALID_SPEAKER_DIRECTIVE", "[speaker_bad name]"]]);
    expect(result.nodes[0]).toMatchObject({
      type: "speech",
      speakerId: "teacher",
      readableText: "Keep [speaker_bad name] and [pause_bad!] literal.",
    });
  });

  it("keeps unsupported standalone and inline pause directives as ordinary speech", () => {
    const result = parseScript({
      source:
        "[pause_custom]\n[speaker_teacher] Keep [pause_archived] literal.",
    });
    expect(result.errors).toEqual([]);
    expect(result.discoveries.pauses).toEqual([]);
    expect(result.nodes.filter((node) => node.type === "pause")).toEqual([]);
    expect(
      result.nodes
        .filter((node) => node.type === "speech")
        .map((node) => (node.type === "speech" ? node.readableText : "")),
    ).toEqual(["[pause_custom]", "Keep [pause_archived] literal."]);
    expect(
      transformScript({ parsedScript: result, entries: [] }).segments.map(
        ({ ttsText }) => ttsText,
      ),
    ).toEqual(["[pause_custom]", "Keep [pause_archived] literal."]);
  });

  it("suppresses only an exact ignored diagnostic without changing literal recovery", () => {
    const source = "[speaker_teacher] Ready.\n[section Database indexes]";
    const first = parseScript({ source });
    const ignored = parseScript({
      source,
      ignoredDiagnostics: [
        {
          code: "MALFORMED_SECTION_DIRECTIVE",
          pattern: "[section Database indexes]",
        },
      ],
    });
    expect(first.errors).toHaveLength(1);
    expect(ignored.errors).toEqual([]);
    expect(ignored.nodes).toEqual(first.nodes);
  });

  it("suppresses every malformed annotation occurrence with the same token pattern", () => {
    const source = [
      "[speaker_teacher] First use: {{resume|cv in this sentence.",
      "Second use in different context: {{resume|cv",
    ].join("\n");
    const first = parseScript({ source });
    const ignored = parseScript({
      source,
      ignoredDiagnostics: [
        { code: "UNCLOSED_PRONUNCIATION_ANNOTATION", pattern: "{{resume|cv" },
      ],
    });

    expect(first.errors).toHaveLength(2);
    expect(first.errors.map(({ offendingText }) => offendingText)).not.toEqual([
      first.errors[0]?.offendingText,
      first.errors[0]?.offendingText,
    ]);
    expect(first.errors.map(({ ignorePattern }) => ignorePattern)).toEqual([
      "{{resume|cv",
      "{{resume|cv",
    ]);
    expect(ignored.errors).toEqual([]);
    expect(ignored.nodes).toEqual(first.nodes);
  });

  it("keeps malformed annotation text literal while still parsing valid annotations on the same line", () => {
    const result = parseScript({
      source:
        "[speaker_teacher] {{resume|cv}} then {{broken}} then {{job|continue}}.",
    });
    expect(result.errors.map(({ code }) => code)).toEqual([
      "INVALID_PRONUNCIATION_ANNOTATION",
    ]);
    expect(result.nodes[0]).toMatchObject({
      type: "speech",
      readableText: "resume then {{broken}} then job.",
      annotations: [
        { displayText: "resume", senseId: "cv" },
        { displayText: "job", senseId: "continue" },
      ],
    });
  });

  it("is deterministic and line-ending equivalent while preserving exact source", () => {
    const lf =
      "[speaker_teacher] One.\n\n[speaker_student] Two {{two|number}}.";
    const crlf = lf.replaceAll("\n", "\r\n");
    const first = parseScript({ source: lf });
    const repeated = parseScript({ source: lf });
    const windows = parseScript({ source: crlf });

    expect(repeated).toEqual(first);
    expect(first.source).toBe(lf);
    expect(windows.source).toBe(crlf);
    expect({
      ...windows,
      source: lf,
      summary: {
        ...windows.summary,
        characterCount: first.summary.characterCount,
      },
    }).toEqual(first);
    expect(JSON.stringify(first)).not.toMatch(
      /timestamp|createdAt|random|uuid/iu,
    );
  });

  it("validates public parser input instead of returning syntax diagnostics", () => {
    expect(() =>
      ParseScriptInputSchema.parse({
        source: "text",
        defaultSpeakerId: "bad speaker",
      }),
    ).toThrow();
    expect(() =>
      parseScript({
        source: "text",
        ignoredDiagnostics: [{ code: "bad", pattern: "text" }],
      }),
    ).toThrow();
  });
});

describe("speaker voice hints", () => {
  it("records a voice hint without speaking the tag or changing the speaker ID", () => {
    const result = parseScript({
      source: [
        "[speaker_alice|af_heart] Hello, I'm Alice.",
        "[speaker_bob|en_US-lessac-medium] And I'm Bob.",
        "[speaker_alice] Alice again.",
        "[speaker_carol] No hint.",
      ].join("\n"),
    });

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(
      result.nodes.flatMap((node) =>
        node.type === "speech" ? [[node.speakerId, node.readableText]] : [],
      ),
    ).toEqual([
      ["alice", "Hello, I'm Alice."],
      ["bob", "And I'm Bob."],
      ["alice", "Alice again."],
      ["carol", "No hint."],
    ]);
    expect(
      result.discoveries.speakers.map(({ id, voiceHint, occurrences }) => ({
        id,
        voiceHint,
        count: occurrences.length,
      })),
    ).toEqual([
      { id: "alice", voiceHint: "af_heart", count: 2 },
      { id: "bob", voiceHint: "en_US-lessac-medium", count: 1 },
      { id: "carol", voiceHint: undefined, count: 1 },
    ]);
    expect("voiceHint" in result.discoveries.speakers[2]!).toBe(false);
    expect(ParseScriptResultSchema.parse(result)).toEqual(result);
  });

  it("takes a hint from a later tag and keeps the first hint on conflicts", () => {
    const result = parseScript({
      source:
        "[speaker_alice] One. [speaker_alice|af_sky] Two.\n[speaker_alice|af_sky] Three. [speaker_alice|am_adam] Four.",
    });

    expect(result.errors).toEqual([]);
    expect(result.discoveries.speakers).toEqual([
      expect.objectContaining({ id: "alice", voiceHint: "af_sky" }),
    ]);
    expect(result.warnings).toEqual([
      {
        code: "CONFLICTING_SPEAKER_VOICE_HINT",
        message:
          "Speaker alice already uses voice hint af_sky; am_adam is ignored.",
        line: 2,
        column: 31,
        offendingText:
          "[speaker_alice|af_sky] Three. [speaker_alice|am_adam] Four.",
        ignorePattern: "[speaker_alice|am_adam]",
        suggestion:
          "Use one voice hint for speaker alice, or remove the |am_adam part. The first hint in the script wins.",
      },
    ]);

    const ignored = parseScript({
      source: "[speaker_alice|af_sky] Three. [speaker_alice|am_adam] Four.",
      ignoredDiagnostics: [
        {
          code: "CONFLICTING_SPEAKER_VOICE_HINT",
          pattern: "[speaker_alice|am_adam]",
        },
      ],
    });
    expect(ignored.warnings).toEqual([]);
  });

  it("blocks malformed hints and keeps them as literal speech", () => {
    const tokens = [
      "[speaker_alice|]",
      "[speaker_alice|bad voice]",
      "[speaker_alice|a|b|c]",
      "[speaker_alice|-leading]",
      "[speaker_alice|mlx:]",
      "[speaker_alice|:ryan]",
      "[speaker_alice|m x:ryan]",
      "[speaker_alice|mlx:ry:an]",
      `[speaker_alice|${"s".repeat(33)}:ryan]`,
      "[speaker_alice|voice/path]",
      `[speaker_alice|${"v".repeat(501)}]`,
    ];
    for (const token of tokens) {
      const result = parseScript({ source: `${token} Literal.` });

      expect(result.errors).toEqual([
        expect.objectContaining({
          code: "INVALID_SPEAKER_VOICE_HINT",
          column: 16,
          ignorePattern: token,
        }),
      ]);
      expect(result.nodes).toEqual([
        expect.objectContaining({
          type: "speech",
          speakerId: SYSTEM_DEFAULT_SPEAKER_ID,
          readableText: `${token} Literal.`,
        }),
      ]);
    }

    const longest = parseScript({
      source: `[speaker_alice|${"v".repeat(500)}] Fine.`,
    });
    expect(longest.errors).toEqual([]);
    expect(longest.discoveries.speakers[0]?.voiceHint).toHaveLength(500);
  });

  it("reports an invalid speaker name before checking its hint", () => {
    const result = parseScript({ source: "[speaker_bad name|af_heart] Text." });

    expect(result.errors.map(({ code }) => code)).toEqual([
      "INVALID_SPEAKER_DIRECTIVE",
    ]);
  });

  it("keeps an escaped hinted tag literal and applies hints to the default speaker", () => {
    const escaped = parseScript({
      source: "\\[speaker_alice|af_heart] stays literal.",
    });
    expect(escaped.errors).toEqual([]);
    expect(escaped.nodes).toEqual([
      expect.objectContaining({
        readableText: "[speaker_alice|af_heart] stays literal.",
      }),
    ]);

    const narrator = parseScript({
      source: "Opening.\n[speaker_narrator|af_sky] Narrator again.",
    });
    expect(narrator.discoveries.speakers).toEqual([
      expect.objectContaining({ id: "narrator", voiceHint: "af_sky" }),
    ]);
  });

  it("detects unescaped speaker directives with or without hints", () => {
    expect(containsSpeakerDirective("[speaker_a] Hi")).toBe(true);
    expect(containsSpeakerDirective("Hi [speaker_a|af_heart] there")).toBe(
      true,
    );
    expect(containsSpeakerDirective("\\[speaker_a|af_heart] literal")).toBe(
      false,
    );
    expect(containsSpeakerDirective("[speaker_bad name]")).toBe(false);
    expect(containsSpeakerDirective("plain text")).toBe(false);
  });
});

describe("speaker service hints and delivery", () => {
  const speechDeliveries = (source: string) =>
    parseScript({ source }).nodes.flatMap((node) =>
      node.type === "speech"
        ? [[node.speakerId, node.readableText, node.delivery]]
        : [],
    );

  it("records a service-qualified voice hint", () => {
    const result = parseScript({
      source: [
        "[speaker_narrator|af_heart] Alice approached the door.",
        "[speaker_alice|mlx:vivian] Is anybody in there?",
        "[speaker_guard|mlx_2:aiden] Who dares?",
      ].join("\n"),
    });

    expect(result.errors).toEqual([]);
    expect(
      result.discoveries.speakers.map(({ id, voiceHint, serviceHint }) => ({
        id,
        voiceHint,
        serviceHint,
      })),
    ).toEqual([
      { id: "narrator", voiceHint: "af_heart", serviceHint: undefined },
      { id: "alice", voiceHint: "vivian", serviceHint: "mlx" },
      { id: "guard", voiceHint: "aiden", serviceHint: "mlx_2" },
    ]);
    expect("serviceHint" in result.discoveries.speakers[0]!).toBe(false);
    expect(ParseScriptResultSchema.parse(result)).toEqual(result);
  });

  it("applies a delivery until the speaker's next directive", () => {
    expect(
      speechDeliveries(
        [
          "Opening line.",
          "[speaker_alice|mlx:vivian|nervous, whispering] Is anybody there?",
          "Still nervous.",
          "[speaker_guard|aiden|  angry, authoritative  ] Who dares?",
          "[speaker_alice||terrified, trembling] I'm sorry!",
          "[speaker_alice] Calm again.",
        ].join("\n"),
      ),
    ).toEqual([
      ["narrator", "Opening line.", undefined],
      ["alice", "Is anybody there?", "nervous, whispering"],
      ["alice", "Still nervous.", "nervous, whispering"],
      ["guard", "Who dares?", "angry, authoritative"],
      ["alice", "I'm sorry!", "terrified, trembling"],
      ["alice", "Calm again.", undefined],
    ]);
  });

  it("keeps the first voice when a later tag only changes delivery", () => {
    const result = parseScript({
      source:
        "[speaker_alice|mlx:vivian|calm] One. [speaker_alice||scared] Two. [speaker_alice|mlx:vivian|happy] Three.",
    });

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.discoveries.speakers).toEqual([
      expect.objectContaining({
        id: "alice",
        voiceHint: "vivian",
        serviceHint: "mlx",
      }),
    ]);
    expect(
      result.nodes.flatMap((node) =>
        node.type === "speech" ? [node.delivery] : [],
      ),
    ).toEqual(["calm", "scared", "happy"]);
    expect(ParseScriptResultSchema.parse(result)).toEqual(result);
  });

  it("warns when a later tag names a different service for the same voice", () => {
    const result = parseScript({
      source: "[speaker_alice|mlx:ryan] One. [speaker_alice|ryan] Two.",
    });

    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: "CONFLICTING_SPEAKER_VOICE_HINT",
        message:
          "Speaker alice already uses voice hint mlx:ryan; ryan is ignored.",
        ignorePattern: "[speaker_alice|ryan]",
      }),
    ]);
  });

  it("blocks malformed deliveries and keeps them as literal speech", () => {
    const cases: Array<[string, number]> = [
      ["[speaker_alice|ryan|]", 21],
      ["[speaker_alice||]", 17],
      ["[speaker_alice|ryan|   ]", 21],
      ["[speaker_alice|ryan|a{b}]", 21],
      [`[speaker_alice||${"d".repeat(501)}]`, 17],
    ];
    for (const [token, column] of cases) {
      const result = parseScript({ source: `${token} Literal.` });

      expect(result.errors).toEqual([
        expect.objectContaining({
          code: "INVALID_SPEAKER_DELIVERY",
          column,
          ignorePattern: token,
        }),
      ]);
      expect(result.nodes).toEqual([
        expect.objectContaining({
          type: "speech",
          speakerId: SYSTEM_DEFAULT_SPEAKER_ID,
          readableText: `${token} Literal.`,
        }),
      ]);
      expect(result.nodes[0]).not.toHaveProperty("delivery");
    }

    const longest = parseScript({
      source: `[speaker_alice||${"d".repeat(500)}] Fine.`,
    });
    expect(longest.errors).toEqual([]);
  });

  it("detects hinted directives with services and deliveries", () => {
    expect(containsSpeakerDirective("[speaker_a|mlx:ryan|calm] Hi")).toBe(true);
    expect(containsSpeakerDirective("[speaker_a||calm] Hi")).toBe(true);
  });
});
