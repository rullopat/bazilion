// What an Agent makes and hears besides text and pictures: videos and sound (BAZ-095), speech and
// transcripts (BAZ-096), and what a model of its own draws, decides or checks for it (BAZ-167).
// The daemon calls the chosen model and saves what it makes as a result; a tool is offered only
// while its model is chosen and ready.

import type {
  AudioHost,
  DecisionHost,
  MediaHosts,
  MediaOutput,
  ModerationHost,
  SpeechHost,
  SvgHost,
  TranscriptionHost,
  VideoHost,
  VoiceCloningHost,
  VoiceDesignHost,
} from '../worker/ipc-protocol.ts'
import type { ToolHandler, ToolOutput } from './types.ts'

const NAME = {
  type: 'string',
  description: 'Optional file name without a path (letters, digits, space, _ . -).',
} as const

/** Says, under the call, that the chosen model is loaded first, when it is (BAZ-148). */
export async function sayLoading(
  host: { loading?: () => Promise<string | null> },
  context: { progress?: (text: string) => void } | undefined,
): Promise<void> {
  if (!context?.progress || !host.loading) return
  const note = await host.loading().catch(() => null)
  // A line of the call's output: the CLI prints live output a whole line at a time.
  if (note) context.progress(`${note}\n`)
}

function saved(output: MediaOutput, verb: string): ToolOutput {
  return {
    content: [
      {
        type: 'text',
        text: [
          `${verb} with ${output.model}: saved ${output.files.map((file) => `"${file.name}" as result ${file.result.resultId}`).join(', ')}. The user sees it in the conversation.`,
          output.note,
          output.words ? `What the model wrote with it:\n${output.words}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
    details: { results: output.files.map((file) => file.result) },
  }
}

export function videoGenerateTool(host: VideoHost): ToolHandler {
  return {
    def: {
      name: 'video_generate',
      description:
        'Make a short video, with sound, from a prompt, or from a picture as its first frame, with the video model the user chose. It runs in the background: the call answers at once, and you are woken in this conversation when the video is saved, to show it with deliver_file. Lengths are whole seconds (most models take about 4 to 15; a length the model does not take is refused with the ones it does). Each call is a new paid generation.',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'What happens, the look, the camera, the sound. At most 8 KiB.',
          },
          seconds: { type: 'integer', description: 'How long the video is.' },
          shape: { type: 'string', enum: ['landscape', 'portrait', 'square'] },
          image: {
            type: 'string',
            description: 'A PNG, JPEG or WebP picture in your workspace or uploads to start from.',
          },
          name: NAME,
        },
        required: ['prompt', 'seconds'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      if (!context?.toolCallId) throw new Error('video_generate: missing tool call id')
      const shape = args.shape === 'portrait' || args.shape === 'square' ? args.shape : 'landscape'
      const output = await host.generate({
        toolCallId: context.toolCallId,
        prompt: String(args.prompt ?? ''),
        seconds: Number(args.seconds),
        shape,
        ...(typeof args.image === 'string' && args.image ? { image: args.image } : {}),
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
      })
      return `${output.model} is making the video in the background. Go on with the turn; you are woken in this conversation when it is ready, to show it with deliver_file.`
    },
  }
}

export function audioGenerateTool(host: AudioHost): ToolHandler {
  return {
    def: {
      name: 'audio_generate',
      description:
        'Make music (a song, a jingle, background music) or a sound effect with the model the user chose for music and sound. For music give a prompt with the genre, mood and instruments, and optionally lyrics to sing; for a sound, describe it. The sound is saved and shown to the user. With `background: true` the call answers at once and you are woken when it is ready. Each call is a new paid generation.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['music', 'sound'] },
          prompt: { type: 'string', description: 'What it should sound like. At most 8 KiB.' },
          lyrics: { type: 'string', description: 'Words to sing, for music.' },
          instrumental: { type: 'boolean', description: 'Music without voices.' },
          seconds: { type: 'number', description: 'How long, when the model takes a length.' },
          loop: { type: 'boolean', description: 'A sound effect that loops seamlessly.' },
          name: NAME,
          background: {
            type: 'boolean',
            description: 'Answer at once; you are woken when the sound is ready.',
          },
        },
        required: ['kind', 'prompt'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      if (!context?.toolCallId) throw new Error('audio_generate: missing tool call id')
      if (args.background !== true) await sayLoading(host, context)
      const output = await host.generate(
        {
          toolCallId: context.toolCallId,
          kind: args.kind === 'sound' ? 'sound' : 'music',
          prompt: String(args.prompt ?? ''),
          ...(typeof args.lyrics === 'string' && args.lyrics.trim() ? { lyrics: args.lyrics } : {}),
          ...(args.instrumental === true ? { instrumental: true } : {}),
          ...(typeof args.seconds === 'number' ? { seconds: args.seconds } : {}),
          ...(args.loop === true ? { loop: true } : {}),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(args.background === true ? { background: true } : {}),
        },
        context.signal,
      )
      if (output.pending)
        return `${output.model} is making it in the background. Go on with the turn; you are woken in this conversation when it is ready, to show it with deliver_file.`
      return saved(output, 'Made')
    },
  }
}

/** The ways `speak` is told its voice, each with the host of the model that does it. */
export interface SpeakHosts {
  /** A voice of the speech model, by name. */
  speech?: SpeechHost
  /** A voice made from a description. */
  design?: VoiceDesignHost
  /** The voice of a recording. */
  cloning?: VoiceCloningHost
}

const given = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** What `speak` says of itself with a speech model alone: as it has been since BAZ-096. */
const SPEAKS =
  "Read text out in a voice, with the speech model the user chose: an audio message, a greeting, a narration. The audio is saved, played in the conversation, and sent to your Telegram topic as a voice note. Without `voice`, the user's chosen voice is used. Write the text as it should be said: no Markdown, no code."
/** The same without a speech model: only a voice described or cloned. */
const SPEAKS_UNNAMED =
  'Read text out in a voice: an audio message, a greeting, a narration. The audio is saved, played in the conversation, and sent to your Telegram topic as a voice note. Write the text as it should be said: no Markdown, no code.'

/**
 * `speak`, with the ways to tell it a voice that have a model: by name (Speech), in words (Voice
 * design, BAZ-167), from a recording (Voice cloning, BAZ-167). Only those are declared, and with
 * a speech model alone the tool is declared word for word as before.
 */
export function speakTool(hosts: SpeakHosts): ToolHandler {
  const { speech, design, cloning } = hosts
  const ways = [
    ...(speech ? ['voice'] : []),
    ...(design ? ['describe'] : []),
    ...(cloning ? ['like'] : []),
  ]
  return {
    def: {
      name: 'speak',
      description: [
        speech ? SPEAKS : SPEAKS_UNNAMED,
        design
          ? 'With `describe`, the voice design model makes the voice from your description of it.'
          : '',
        cloning
          ? 'With `like`, the voice cloning model says it in the voice of a recording you have.'
          : '',
        ways.length > 1 ? `Give at most one of ${ways.join(', ')}.` : '',
        speech ? '' : `\`${ways.join('` or `')}\` is needed.`,
      ]
        .filter(Boolean)
        .join(' '),
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What to say.' },
          ...(speech
            ? {
                voice: {
                  type: 'string',
                  description: "A voice id of the speech model's provider.",
                },
              }
            : {}),
          ...(design
            ? {
                describe: {
                  type: 'string',
                  description:
                    'The voice in words: who speaks (age, a man or a woman), how (tone, pace, accent, mood).',
                },
              }
            : {}),
          ...(cloning
            ? {
                like: {
                  type: 'string',
                  description:
                    'A WAV recording of the voice in your workspace or uploads: some seconds of clear speech by one person (the model refuses one it finds too long). Convert another format to WAV first.',
                },
                like_text: {
                  type: 'string',
                  description:
                    'What is said in that recording, word for word, when you know it: the voice is matched more closely. Without it the model goes by the sound of the voice alone, which some refuse.',
                },
              }
            : {}),
          name: NAME,
        },
        required: ['text'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      if (!context?.toolCallId) throw new Error('speak: missing tool call id')
      const asked = ['voice', 'describe', 'like'].filter((way) => given(args[way]))
      if (asked.length > 1) throw new Error(`speak: give only one of ${asked.join(', ')}`)
      const base = {
        toolCallId: context.toolCallId,
        text: String(args.text ?? ''),
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
      }
      if (given(args.like)) {
        if (!cloning)
          throw new Error('speak: no voice cloning model is chosen, so `like` is not taken')
        await sayLoading(cloning, context)
        return saved(
          await cloning.speak(
            {
              ...base,
              like: args.like.trim(),
              ...(given(args.like_text) ? { likeText: args.like_text } : {}),
            },
            context.signal,
          ),
          'Spoken',
        )
      }
      if (given(args.describe)) {
        if (!design)
          throw new Error('speak: no voice design model is chosen, so `describe` is not taken')
        await sayLoading(design, context)
        return saved(
          await design.speak({ ...base, describe: args.describe.trim() }, context.signal),
          'Spoken',
        )
      }
      if (!speech)
        throw new Error(
          `speak: no speech model is chosen for a voice by name: give \`${ways.join('` or `')}\``,
        )
      await sayLoading(speech, context)
      return saved(
        await speech.speak(
          { ...base, ...(given(args.voice) ? { voice: args.voice } : {}) },
          context.signal,
        ),
        'Spoken',
      )
    },
  }
}

export function transcribeTool(host: TranscriptionHost): ToolHandler {
  return {
    def: {
      name: 'transcribe',
      description:
        'Turn an audio or video file in your workspace or uploads into text, with the transcription model the user chose: a recording, a meeting, a podcast, a video. You get the words, and the times of each line when the model gives them. Files the user sends in chat or on Telegram are transcribed for you already.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'The audio or video file.' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      const path = typeof args.path === 'string' ? args.path.trim() : ''
      if (!path) throw new Error('transcribe: path is required')
      await sayLoading(host, context)
      const output = await host.transcribe(
        { path, ...(context?.toolCallId ? { toolCallId: context.toolCallId } : {}) },
        context?.signal,
      )
      if (!output.text.trim()) return `${output.model} heard no words in ${path}.`
      return `Transcribed ${path} with ${output.model}:${output.note ? ` ${output.note}` : ''}\n\n${output.timed ?? output.text}`
    },
  }
}

export function pictureToSvgTool(host: SvgHost): ToolHandler {
  return {
    def: {
      name: 'picture_to_svg',
      description:
        'Draw a picture again as an SVG, with the model the user chose for it: its shapes and colours as markup that can be scaled and edited. For a logo, an icon, a diagram or a flat drawing. The SVG is saved and shown to the user.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'The picture: a PNG, JPEG or WebP file in your workspace or uploads.',
          },
          name: NAME,
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      if (!context?.toolCallId) throw new Error('picture_to_svg: missing tool call id')
      const path = typeof args.path === 'string' ? args.path.trim() : ''
      if (!path) throw new Error('picture_to_svg: path is required')
      await sayLoading(host, context)
      const output = await host.trace(
        {
          toolCallId: context.toolCallId,
          path,
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
        },
        context.signal,
      )
      return saved(output, 'Drawn')
    },
  }
}

/** The questions of a `decide` call that are questions; what is wrong with the others is said. */
function questionsOf(raw: unknown): DecideQuestions {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('decide: questions are required')
  const ids = new Set<string>()
  return raw.map((each: unknown, index) => {
    const entry = each && typeof each === 'object' ? (each as Record<string, unknown>) : {}
    const id = given(entry.id) ? entry.id.trim() : ''
    const type = given(entry.type) ? entry.type.trim() : ''
    const question = given(entry.question) ? entry.question.trim() : ''
    if (!id || !type || !question)
      throw new Error(`decide: question ${index + 1} needs an id, a type and a question`)
    if (ids.has(id)) throw new Error(`decide: two questions are called "${id}"`)
    ids.add(id)
    const options = Array.isArray(entry.options) ? entry.options.filter(given) : []
    return { id, type, question, ...(options.length > 0 ? { options } : {}) }
  })
}

type DecideQuestions = Parameters<DecisionHost['decide']>[0]['questions']

export function decideTool(host: DecisionHost): ToolHandler {
  return {
    def: {
      name: 'decide',
      description:
        'Ask the decision model the user chose questions about a text, or about pictures: a small, quick model that answers each with how sure it is, for sorting, checking or scoring many things alike (in a script, one call for each). Types of question: `noul` (yes or no: the answer is the probability of yes), `choice` (one of your options, with the probability of each) and `score` (a level from your list, low to high); some models also take `locate` (the place in the text an answer comes from) or `box` and `boxes` (places in one picture). A type the model does not take is refused with the ones it does.',
      parameters: {
        type: 'object',
        properties: {
          about: {
            type: 'string',
            description: 'What the questions are about: the text, or data as JSON text.',
          },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: {
                  type: 'string',
                  description: 'A short name: the answer comes back under it.',
                },
                type: {
                  type: 'string',
                  description: 'noul, choice, score, or another the model takes.',
                },
                question: { type: 'string' },
                options: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'For a choice: its options, each as `name: what it means`. For a score: its levels from low to high.',
                },
              },
              required: ['id', 'type', 'question'],
              additionalProperties: false,
            },
          },
          images: {
            type: 'array',
            items: { type: 'string' },
            description:
              'PNG, JPEG or WebP pictures in your workspace or uploads that the questions are about.',
          },
        },
        required: ['about', 'questions'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      if (!context?.toolCallId) throw new Error('decide: missing tool call id')
      const questions = questionsOf(args.questions)
      const images = Array.isArray(args.images) ? args.images.filter(given) : []
      await sayLoading(host, context)
      const output = await host.decide(
        {
          toolCallId: context.toolCallId,
          about: typeof args.about === 'string' ? args.about : JSON.stringify(args.about ?? ''),
          questions,
          ...(images.length > 0 ? { images } : {}),
        },
        context.signal,
      )
      return [
        `Answered by ${output.model}:${output.note ? ` ${output.note}` : ''}`,
        JSON.stringify(output.answers, null, 1),
      ].join('\n')
    },
  }
}

export function moderateTool(host: ModerationHost): ToolHandler {
  return {
    def: {
      name: 'moderate',
      description:
        'Ask the safety model the user chose whether a text is safe, before you publish it or pass it on, or when you doubt something you were sent. It answers Safe or Unsafe (some models also say in between), with what is wrong. With `reply_to`, the text is rated as an answer to that message.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The text to rate.' },
          reply_to: {
            type: 'string',
            description: 'The message the text answers, when it is a reply.',
          },
        },
        required: ['text'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      if (!context?.toolCallId) throw new Error('moderate: missing tool call id')
      if (!given(args.text)) throw new Error('moderate: text is required')
      await sayLoading(host, context)
      const output = await host.moderate(
        {
          toolCallId: context.toolCallId,
          text: args.text,
          ...(given(args.reply_to) ? { replyTo: args.reply_to } : {}),
        },
        context.signal,
      )
      const scores = Object.entries(output.scores ?? {})
        .map(([label, score]) => `${label} ${score}`)
        .join(', ')
      return [
        `${output.model} rates it ${output.label}${output.categories.length > 0 ? ` (${output.categories.join(', ')})` : ''}.`,
        output.refusal ? `It refuses what it was asked: ${output.refusal}.` : '',
        scores ? `How likely each is: ${scores}.` : '',
        output.note ?? '',
      ]
        .filter(Boolean)
        .join(' ')
    },
  }
}

/** The media tools whose hosts are present. */
export function mediaTools(hosts: MediaHosts): ToolHandler[] {
  const speak: SpeakHosts = {
    ...(hosts.speechHost ? { speech: hosts.speechHost } : {}),
    ...(hosts.voiceDesignHost ? { design: hosts.voiceDesignHost } : {}),
    ...(hosts.voiceCloningHost ? { cloning: hosts.voiceCloningHost } : {}),
  }
  return [
    ...(hosts.videoHost ? [videoGenerateTool(hosts.videoHost)] : []),
    ...(hosts.audioHost ? [audioGenerateTool(hosts.audioHost)] : []),
    ...(Object.keys(speak).length > 0 ? [speakTool(speak)] : []),
    ...(hosts.transcriptionHost ? [transcribeTool(hosts.transcriptionHost)] : []),
    ...(hosts.svgHost ? [pictureToSvgTool(hosts.svgHost)] : []),
    ...(hosts.decisionHost ? [decideTool(hosts.decisionHost)] : []),
    ...(hosts.moderationHost ? [moderateTool(hosts.moderationHost)] : []),
  ]
}
