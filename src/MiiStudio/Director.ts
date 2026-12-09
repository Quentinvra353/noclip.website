// The "réalisateur": turns a dialogue script and its voice recordings into a finished video.
// It picks a map, places the Miis, writes their sequences (poses, emotions, lip-flap from the
// voice), plans the camera shots and records everything, sound and subtitles included.

import { mat4, vec3 } from 'gl-matrix';
import type { Viewer } from '../viewer.js';
import { GlobalSaveManager } from '../SaveManager.js';
import { VideoRecorder, RecordingCameraController } from '../Studio.js';
import { EXPRESSIONS, MIITOMO_POSE_NAMES, MiiActor, MiiActorState, MiiLayer, MiiStep } from './MiiLayer.js';
import { BUILTIN_SPOTS, MapSpot } from './MapCatalog.js';
import { ProjectFolder } from './ProjectFolder.js';

const SPOTS_KEY = 'MiiStudio_Spots';
const SAMPLE_RATE = 48000;
// Lip-flap and sequence resolution.
const HOP = 1 / 60;
const STEP_RATE = 30;

export interface DirectorLine {
    // Cast member who speaks.
    who: string;
    text: string;
    emotion?: string;
    pose?: string;
    // Emotion of everyone else while this line is said.
    reaction?: string;
    shot?: 'auto' | 'wide' | 'close';
    // Name of this line's audio file; lines without one share the project's single audio file.
    audio?: string;
    // Filled in by the director (seconds in the video).
    start?: number;
    end?: number;
}

export interface DirectorCastMember {
    // Name used in the script.
    id: string;
    // Name of the Mii in the library ("Mes Mii et objets"); the script name when left out.
    mii?: string;
    emotion?: string;
}

export interface DirectorProject {
    title?: string;
    format?: 'portrait' | 'landscape';
    // A spot id from the catalogue, a scene id ("mkwii/beginner_course") or "auto".
    map?: string;
    // Words matched against the catalogue's tags when the map is "auto".
    mood?: string[];
    cast?: DirectorCastMember[];
    lines: DirectorLine[];
    // One audio file for the whole dialogue, split on its silences.
    audio?: string;
    // Seconds before the first line, between lines and after the last one.
    lead?: number;
    gap?: number;
    tail?: number;
    subtitles?: boolean;
    framerate?: number;
    supersample?: number;
}

export interface DirectorHost {
    getLayer(): MiiLayer | null;
    getViewer(): Viewer | null;
    findLibraryEntry(name: string): { name: string, model?: string, faces?: Record<string, string>, object?: boolean } | undefined;
    libraryNames(): string[];
    addActorState(state: MiiActorState): Promise<MiiActor>;
    sceneChanged(): void;
    setMessage(message: string): void;
    supersample(): number;
    // Adds (or updates) a Mii in the library from its .glb and .miiemo files.
    importMii(name: string, glb: File | null, emotions: File | null): Promise<void>;
}

const AUDIO_FILE = /\.(mp3|wav|m4a|ogg|aac|flac)$/i;

interface Shot {
    start: number;
    end: number;
    kind: 'wide' | 'close';
    subject: number;
    // Which side the close-up comes from (+1 / -1), to vary the angles.
    side: number;
}

interface Plan {
    project: DirectorProject;
    spot: MapSpot;
    duration: number;
    audio: AudioBuffer;
    actors: MiiActor[];
    shots: Shot[];
    size: number;
    // Horizontal direction from the scene toward the camera side, and the line the Miis stand on.
    toCamera: vec3;
    right: vec3;
}

function normalizeName(s: string): string {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const EMOTION_ALIASES: Record<string, string> = {
    'normal': 'normal', 'neutre': 'normal', 'calme': 'normal',
    'content': 'smile', 'sourire': 'smile', 'souriant': 'smile', 'heureux': 'smile', 'heureuse': 'smile', 'gentil': 'smile',
    'colere': 'anger', 'enerve': 'anger', 'enervee': 'anger', 'fache': 'anger', 'fachee': 'anger',
    'triste': 'sorrow', 'tristesse': 'sorrow', 'decu': 'sorrow', 'decue': 'sorrow',
    'surpris': 'surprise', 'surprise': 'surprise', 'choque': 'surprise', 'choquee': 'surprise', 'etonne': 'surprise',
    'yeux fermes': 'blink', 'frustre': 'frustrated', 'frustree': 'frustrated',
    'ennuye': '19', 'ennuyee': '19', 'soupir': '21', 'blase': '21', 'degoute': '23', 'degoutee': '23',
    'amoureux': '25', 'amoureuse': '25', 'determine': '27', 'determinee': '27', 'motive': '27',
    'pleure': '29', 'en pleurs': '29', 'grand sourire': '31', 'mort de rire': '31', 'rigole': '31', 'coquin': '33',
    'fier': '37', 'fiere': '37', 'resolu': '39', 'incredule': '41', 'ruse': '43', 'malin': '43', 'tire la langue': '45',
    'innocent': '47', 'innocente': '47', 'miam': '53', 'argent': '55', 'perdu': '57', 'perdue': '57', 'joyeux': '59', 'joyeuse': '59',
    'vide': '61', 'grognon': '63', 'emu': '65', 'emue': '65', 'supplie': '66', 'chante': '67', 'sidere': '69', 'sideree': '69',
    'demotive': '70', 'repu': '72', 'endormi': '73', 'fatigue': '73', 'etourdi': '76', 'pas interesse': '79', 'espiegle': '80',
    'furieux': '81', 'furieuse': '81',
};

const POSE_ALIASES: Record<string, string> = {
    'attente': 'Wait', 'debout': 'Wait', 'salut': 'Finish', 'salue': 'Finish', 'victoire': 'Finish',
    'bras le long du corps': 'Pose.01', 'bras ecartes': 'Pose.02', 'main sur le coeur': 'Pose.03',
    'coucou': 'Pose.04', 'main levee': 'Pose.04', 'bras croises': 'Pose.05', 'bras au ciel': 'Pose.06', 'un bras leve': 'Pose.06',
    'montre du doigt': 'Pose.07', 'pointe': 'Pose.07', 'accuse': 'Pose.07', 'bras en l air': 'Pose.08', 'deux bras en l air': 'Pose.08',
    'muscles': 'Pose.09', 'montre ses muscles': 'Pose.09', 'mains devant la bouche': 'Pose.10', 'genou leve': 'Pose.11', 'course': 'Pose.11',
    'mains sur les hanches': 'Pose.12', 'se penche': 'Pose.12', 'coup de poing': 'Pose.13', 'poing': 'Pose.13',
    'reflechit': 'Pose.14', 'main au menton': 'Pose.14', 'bras en croix': 'Pose.15', 'fatigue dos voute': 'Pose.16', 'dos voute': 'Pose.16', 'epuise': 'Pose.16',
};

// Emotion id from a code ("smile", "25") or a French word.
export function resolveEmotion(word: string): string | null {
    const raw = word.trim();
    if (EXPRESSIONS.some((e) => e.id === raw))
        return raw;
    const n = normalizeName(raw);
    if (EMOTION_ALIASES[n] !== undefined)
        return EMOTION_ALIASES[n];
    const byName = EXPRESSIONS.find((e) => normalizeName(e.name) === n);
    return byName?.id ?? null;
}

// Animation clip from a code ("Pose.05") or a French description.
export function resolvePose(word: string): string | null {
    const raw = word.trim();
    if (MIITOMO_POSE_NAMES[raw] !== undefined)
        return raw;
    const n = normalizeName(raw);
    const m = n.match(/^pose (\d+)$/);
    if (m !== null)
        return `Pose.${m[1].padStart(2, '0')}`;
    if (POSE_ALIASES[n] !== undefined)
        return POSE_ALIASES[n];
    for (const [clip, name] of Object.entries(MIITOMO_POSE_NAMES))
        if (normalizeName(name) === n)
            return clip;
    return null;
}

// The same face with the mouth open, used for lip-flap.
export function openMouthOf(emotion: string): string | null {
    if (emotion.endsWith('_open_mouth'))
        return emotion;
    if (['normal', 'smile', 'anger', 'sorrow', 'surprise', 'blink', 'wink_left', 'wink_right'].includes(emotion))
        return `${emotion}_open_mouth`;
    const pairs: Record<string, string> = {
        '19': '20', '21': '22', '23': '24', '25': '26', '27': '28', '29': '30', '31': '32', '35': '36', '37': '38', '39': '40',
        '55': '56', '57': '58', '59': '60', '63': '64', '65': '66', '67': '68', 'like_wink_left': 'smile_open_mouth', 'like_wink_right': 'smile_open_mouth',
        'frustrated': 'anger_open_mouth', '81': 'anger_open_mouth',
    };
    return pairs[emotion] ?? null;
}

// Reads the script format Quentin writes:
//   # titre: Le kart volé
//   # map: auto            (or a scene id like mkwii/beginner_course)
//   # ambiance: course, soleil
//   # format: vertical     (or horizontal)
//   # sous-titres: oui
//   PAUL (colère, montre du doigt): Qui a pris mon kart ?!
//   LUC (innocent, plan large): Pas moi… je crois.
export function parseScript(text: string): DirectorProject {
    const trimmed = text.trim();
    if (trimmed.startsWith('{'))
        return JSON.parse(trimmed) as DirectorProject;

    const project: DirectorProject = { lines: [] };
    const castIds = new Map<string, string>();
    for (const rawLine of trimmed.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === '')
            continue;
        if (line.startsWith('#')) {
            const m = line.slice(1).match(/^\s*([^:]+?)\s*:\s*(.*)$/);
            if (m === null)
                continue;
            const key = normalizeName(m[1]), value = m[2].trim();
            if (key === 'titre' || key === 'title')
                project.title = value;
            else if (key === 'map' || key === 'carte' || key === 'decor')
                project.map = value;
            else if (key === 'ambiance' || key === 'mood' || key === 'tags')
                project.mood = value.split(/[,;]/).map((s) => s.trim()).filter((s) => s !== '');
            else if (key === 'format')
                project.format = /hori|paysage|land|16/.test(normalizeName(value)) ? 'landscape' : 'portrait';
            else if (key === 'sous titres' || key === 'subtitles')
                project.subtitles = !/^(non|no|off|0|false)$/.test(normalizeName(value));
            else if (key === 'audio')
                project.audio = value;
            else if (key === 'pause' || key === 'gap')
                project.gap = parseFloat(value);
            continue;
        }
        const m = line.match(/^([^():]+?)\s*(?:\(([^)]*)\))?\s*:\s*(.+)$/);
        if (m === null)
            throw new Error(`Ligne incomprise : « ${line} ». Écris NOM (émotion, pose) : texte`);
        const who = m[1].trim();
        const key = normalizeName(who);
        if (!castIds.has(key))
            castIds.set(key, who);
        const out: DirectorLine = { who: castIds.get(key)!, text: m[3].trim() };
        for (const token of (m[2] ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '')) {
            const n = normalizeName(token);
            if (n === 'plan large' || n === 'large')
                out.shot = 'wide';
            else if (n === 'gros plan' || n === 'serre')
                out.shot = 'close';
            else if (n.startsWith('reaction '))
                out.reaction = resolveEmotion(token.replace(/^\s*r[ée]action\s*/i, '')) ?? undefined;
            else if (resolveEmotion(token) !== null && out.emotion === undefined && resolvePose(token) === null)
                out.emotion = resolveEmotion(token)!;
            else if (resolvePose(token) !== null && out.pose === undefined)
                out.pose = resolvePose(token)!;
            else if (resolveEmotion(token) !== null && out.emotion === undefined)
                out.emotion = resolveEmotion(token)!;
            else if (resolvePose(token) !== null || resolveEmotion(token) !== null)
                continue; // A second pose or emotion: the first one wins.
            else
                throw new Error(`« ${token} » n'est ni une émotion ni une pose connue (ligne « ${line} »).`);
        }
        project.lines.push(out);
    }
    if (project.lines.length === 0)
        throw new Error('Le script ne contient aucune réplique.');
    return project;
}

function mulberry32(seed: number): () => number {
    return () => {
        seed |= 0; seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

function smooth(x: number): number {
    x = Math.min(Math.max(x, 0), 1);
    return x * x * (3 - 2 * x);
}

function wait(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

function nextFrames(n: number): Promise<void> {
    return new Promise((resolve) => {
        const step = () => (--n <= 0) ? resolve() : requestAnimationFrame(step);
        requestAnimationFrame(step);
    });
}

async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
    const t0 = performance.now();
    while (!cond()) {
        if (performance.now() - t0 > timeoutMs)
            throw new Error(`Trop long : ${what}.`);
        await wait(100);
    }
}

// RMS loudness of a mono mix, one value per HOP.
export function envelope(buf: AudioBuffer, from: number = 0, to: number = buf.duration): Float32Array {
    const sr = buf.sampleRate, hop = Math.round(HOP * sr);
    const start = Math.floor(from * sr), end = Math.min(Math.floor(to * sr), buf.length);
    const n = Math.max(0, Math.ceil((end - start) / hop));
    const out = new Float32Array(n);
    const chans = [...Array(buf.numberOfChannels).keys()].map((c) => buf.getChannelData(c));
    for (let i = 0; i < n; i++) {
        let sum = 0, count = 0;
        for (let j = start + i * hop; j < Math.min(start + (i + 1) * hop, end); j++) {
            let v = 0;
            for (const ch of chans) v += ch[j];
            v /= chans.length;
            sum += v * v; count++;
        }
        out[i] = Math.sqrt(sum / Math.max(count, 1));
    }
    return out;
}

function percentile(values: Float32Array, p: number): number {
    const sorted = Array.from(values).sort((a, b) => a - b);
    return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

// Open/closed mouth per HOP: open on loud parts, with hysteresis and a minimum hold so it reads as talking.
export function mouthTrack(env: Float32Array): Uint8Array {
    const peak = percentile(env, 0.9);
    const openAt = peak * 0.3, closeAt = peak * 0.18;
    const out = new Uint8Array(env.length);
    let open = 0, held = 0;
    for (let i = 0; i < env.length; i++) {
        held++;
        const want = open ? (env[i] > closeAt ? 1 : 0) : (env[i] > openAt ? 1 : 0);
        // Long vowels: close briefly every ~0.2 s so the mouth keeps moving.
        const flap = open && held > 12 ? 0 : want;
        if (flap !== open && held >= 3) {
            open = flap;
            held = 0;
        }
        out[i] = open;
    }
    return out;
}

// Splits one recording into one segment per line. Each line's share of the speech follows its
// text length; the cut goes into the nearest pause, even a very short one, so a tight ElevenLabs
// take or a cut-down "derush" works as well as one with blanks between the lines.
export function splitOnSilences(buf: AudioBuffer, weights: number[]): { start: number, end: number }[] {
    const env = envelope(buf);
    const peak = percentile(env, 0.9);
    const threshold = Math.max(peak * 0.08, 1e-4);
    let first = 0;
    while (first < env.length && env[first] < threshold) first++;
    let last = env.length - 1;
    while (last > first && env[last] < threshold) last--;
    const speechStart = first * HOP, speechEnd = (last + 1) * HOP;

    // Pauses: quiet runs of at least 3 hops (50 ms); their middle is where to cut.
    const quiet = peak * 0.15;
    const pauses: { at: number, length: number }[] = [];
    let runStart = -1;
    for (let i = first; i <= last + 1; i++) {
        const silent = i <= last && env[i] < quiet;
        if (silent && runStart < 0)
            runStart = i;
        else if (!silent && runStart >= 0) {
            if (i - runStart >= 3)
                pauses.push({ at: (runStart + i) / 2 * HOP, length: (i - runStart) * HOP });
            runStart = -1;
        }
    }

    // Choose the cuts among the pauses so every line lasts about what its text length predicts,
    // with a bonus for longer pauses (sentence ends). Dynamic programming over (line, pause).
    const total = weights.reduce((x, y) => x + y, 0) || 1;
    const expected = weights.map((w) => (speechEnd - speechStart) * w / total);
    const points = [{ at: speechStart, length: 0 }, ...pauses, { at: speechEnd, length: 0 }];
    const K = weights.length, P = points.length;
    const segCost = (k: number, i: number, j: number) => {
        const d = points[j].at - points[i].at, e = expected[k];
        return ((d - e) / Math.max(e, 0.6)) ** 2;
    };
    const cost: number[][] = [...Array(K + 1)].map(() => new Array(P).fill(Infinity));
    const from: number[][] = [...Array(K + 1)].map(() => new Array(P).fill(-1));
    cost[0][0] = 0;
    for (let k = 1; k <= K; k++)
        for (let j = 1; j < P; j++) {
            if ((k === K) !== (j === P - 1))
                continue;
            const bonus = j < P - 1 ? points[j].length * 4 : 0;
            for (let i = 0; i < j; i++) {
                if (cost[k - 1][i] === Infinity)
                    continue;
                const c = cost[k - 1][i] + segCost(k - 1, i, j) - bonus;
                if (c < cost[k][j]) { cost[k][j] = c; from[k][j] = i; }
            }
        }
    if (cost[K][P - 1] === Infinity) {
        // Fewer pauses than lines: share the speech by text length.
        const out: { start: number, end: number }[] = [];
        let t = speechStart;
        for (const e of expected) { out.push({ start: t, end: t + e }); t += e; }
        return out;
    }
    const cuts: number[] = [];
    for (let k = K, j = P - 1; k > 0; j = from[k][j], k--)
        cuts.unshift(j);
    const out: { start: number, end: number }[] = [];
    let prev = 0;
    for (const j of cuts) { out.push({ start: points[prev].at, end: points[j].at }); prev = j; }
    return out;
}

export function wordChunks(text: string): string[] {
    const words = text.split(/\s+/).filter((w) => w !== '');
    const out: string[] = [];
    let cur: string[] = [];
    for (const w of words) {
        // Keep French punctuation glued to the word before it.
        if (/^[!?:;»]+$/.test(w) && cur.length > 0)
            cur[cur.length - 1] += ` ${w}`;
        else
            cur.push(w);
        if (cur.length >= 3 || cur.join(' ').length >= 16 || /[.!?…]$/.test(w)) {
            out.push(cur.join(' '));
            cur = [];
        }
    }
    if (cur.length > 0)
        out.push(cur.join(' '));
    return out;
}

export class DirectorCamera implements RecordingCameraController {
    public durationMs: number;
    private eye = vec3.create();
    private target = vec3.create();
    private up = vec3.fromValues(0, 1, 0);

    constructor(private viewer: Viewer, private plan: Plan, private aspect: number) {
        this.durationMs = plan.duration * 1000;
    }

    private actorPos(i: number): vec3 {
        const p = this.plan.actors[i].state.position;
        return vec3.fromValues(p[0], p[1], p[2]);
    }

    public setElapsedTime(timeMs: number): void {
        const t = timeMs / 1000;
        const shots = this.plan.shots;
        let shot = shots[0];
        for (const s of shots)
            if (s.start <= t)
                shot = s;
        const k = smooth((t - shot.start) / Math.max(shot.end - shot.start, 0.01));
        this.frame(shot, k);
        mat4.targetTo(this.viewer.camera.worldMatrix, this.eye, this.target, this.up);
        this.viewer.camera.worldMatrixUpdated();
    }

    private frame(shot: Shot, k: number): void {
        const { size, toCamera, right, actors } = this.plan;
        const vfov = this.viewer.camera.fovY;
        const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.aspect);
        const center = vec3.create();
        let minY = Infinity;
        for (let i = 0; i < actors.length; i++) {
            vec3.add(center, center, this.actorPos(i));
            minY = Math.min(minY, actors[i].state.position[1]);
        }
        vec3.scale(center, center, 1 / actors.length);

        const dir = vec3.create();
        let dist: number;
        if (shot.kind === 'wide') {
            let halfWidth = size * 0.4;
            for (let i = 0; i < actors.length; i++)
                halfWidth = Math.max(halfWidth, Math.abs(vec3.dot(vec3.sub(vec3.create(), this.actorPos(i), center), right)) + size * 0.4);
            // Vertical: leave room for the place around the Mii (about half the height of the image).
            const halfHeight = this.aspect < 1 ? size * 0.95 : size * 0.62;
            dist = Math.max(halfWidth * 1.05 / Math.tan(hfov / 2), halfHeight / Math.tan(vfov / 2));
            vec3.set(this.target, center[0], minY + size * (this.aspect < 1 ? 0.62 : 0.48), center[2]);
            // Slow push-in and a little drift sideways.
            dist *= 1.06 - 0.08 * k;
            vec3.scaleAndAdd(dir, toCamera, right, 0.12 * (k - 0.5) * shot.side);
        } else {
            const subject = this.actorPos(shot.subject);
            const others = vec3.sub(vec3.create(), center, subject);
            others[1] = 0;
            if (vec3.length(others) > 1e-6)
                vec3.normalize(others, others);
            // Three-quarter view from the side of the person listening.
            vec3.scaleAndAdd(dir, toCamera, others, 0.55);
            vec3.scaleAndAdd(dir, dir, right, 0.1 * shot.side);
            // Vertical: head and chest fill the image. The Mii is about 0.95 * size tall.
            if (this.aspect < 1) {
                vec3.set(this.target, subject[0], subject[1] + size * 0.7, subject[2]);
                dist = size * 0.32 / Math.tan(vfov / 2);
            } else {
                vec3.set(this.target, subject[0], subject[1] + size * 0.6, subject[2]);
                dist = Math.max(size * 0.42 / Math.tan(vfov / 2), size * 0.38 / Math.tan(hfov / 2));
            }
            dist *= 1.04 - 0.07 * k;
        }
        dir[1] = 0;
        vec3.normalize(dir, dir);
        const elevation = (shot.kind === 'wide' ? 9 : 4) * Math.PI / 180;
        vec3.scaleAndAdd(this.eye, this.target, dir, dist * Math.cos(elevation));
        this.eye[1] += dist * Math.sin(elevation);
        this.eye[1] = Math.max(this.eye[1], minY + size * 0.35);
    }
}

export class Director {
    public lastVideo: { buffer: ArrayBuffer, filename: string, mimeType: string } | null = null;
    public lastPlan: Plan | null = null;
    public busy = false;
    private recorder: VideoRecorder | null = null;
    private previewing = false;

    public folder = new ProjectFolder();

    constructor(private host: DirectorHost) {
        this.folder.restore();
    }

    // A Mii folder of the linked folder (e.g. "02_PERSONNAGES/Blamiito0o"): its .glb and .miiemo go
    // to the library, under the folder's name.
    public async importMiiFromFolder(path: string): Promise<void> {
        const files = await this.folder.list(path);
        const glb = files.find((f) => f.kind === 'file' && /\.glb$/i.test(f.name));
        const emo = files.find((f) => f.kind === 'file' && /\.(miiemo)$/i.test(f.name));
        const name = path.split(/[\\/]/).filter((x) => x !== '').pop() ?? 'Mii';
        await this.host.importMii(name, glb ? await this.folder.file(`${path}/${glb.name}`) : null, emo ? await this.folder.file(`${path}/${emo.name}`) : null);
    }

    // A short's folder of the linked folder (e.g. "05_SHORTS/EN/MON_SHORT"): reads its script
    // (01_SCRIPT/*.txt, or a .txt next to it) and voice (02_VOIX, or "# audio:" in the script),
    // makes the video and saves it in 03_RECS.
    public async makeFromFolder(path: string): Promise<string> {
        const f = this.folder;
        const root = await f.list(path);
        const has = (n: string) => root.some((e) => e.kind === 'directory' && e.name === n);
        const txts = (has('01_SCRIPT') ? (await f.list(`${path}/01_SCRIPT`)).map((e) => ({ ...e, name: `01_SCRIPT/${e.name}` })) : root)
            .filter((e) => e.kind === 'file' && /\.txt$/i.test(e.name));
        let script: string | null = null;
        for (const t of txts) {
            const text = await (await f.file(`${path}/${t.name}`)).text();
            if (/^\s*#|^[^\n:]+:/m.test(text) && (script === null || /script/i.test(t.name)))
                script = text;
        }
        if (script === null)
            throw new Error(`Pas de script (.txt) dans ${path}/01_SCRIPT.`);
        const project = parseScript(script);
        const audio = new Map<string, Blob>();
        const voiceDir = has('02_VOIX') ? `${path}/02_VOIX` : path;
        for (const e of await f.list(voiceDir))
            if (e.kind === 'file' && AUDIO_FILE.test(e.name) && (project.audio === undefined || e.name === project.audio))
                audio.set(e.name, await f.file(`${voiceDir}/${e.name}`));
        if (audio.size === 0)
            throw new Error(`Pas de voix dans ${voiceDir}${project.audio !== undefined ? ` (« ${project.audio} »)` : ''}.`);
        if (audio.size > 1 && project.lines.length !== audio.size && project.audio === undefined)
            throw new Error(`${audio.size} fichiers audio dans ${voiceDir} pour ${project.lines.length} répliques : garde-en un seul, ou un par réplique, ou indique « # audio: nom du fichier ».`);
        const video = await this.make(project, audio, false);
        if (video === null)
            throw new Error('Tournage annulé.');
        const out = `${path}/03_RECS/${video.filename}`;
        await f.write(out, video.buffer);
        this.host.setMessage(`Réalisateur : vidéo enregistrée dans ${f.name}/${out}.`);
        return out;
    }

    // Spots: the built-in catalogue plus the ones saved from the panel.
    public getSpots(): MapSpot[] {
        let saved: MapSpot[] = [];
        try { saved = JSON.parse(window.localStorage.getItem(SPOTS_KEY) ?? '[]'); } catch (e) {}
        return [...BUILTIN_SPOTS, ...saved];
    }

    // Saves the current view as a place where the director can film.
    public saveCurrentSpot(title: string, tags: string[]): MapSpot {
        const viewer = this.host.getViewer(), layer = this.host.getLayer();
        const scene = this.currentSceneId();
        if (viewer === null || scene === null)
            throw new Error('Ouvre d\'abord une map.');
        const sizes = (layer?.actors ?? []).filter((a) => !a.isObject).map((a) => a.state.size);
        const spot: MapSpot = {
            id: `${scene}#${Date.now().toString(36)}`, title: title || scene, scene, tags,
            camera: Array.from(viewer.camera.worldMatrix), fovY: viewer.camera.fovY,
            miiSize: sizes.length > 0 ? sizes[0] : undefined,
        };
        let saved: MapSpot[] = [];
        try { saved = JSON.parse(window.localStorage.getItem(SPOTS_KEY) ?? '[]'); } catch (e) {}
        saved.push(spot);
        window.localStorage.setItem(SPOTS_KEY, JSON.stringify(saved));
        return spot;
    }

    public pickSpot(project: DirectorProject): MapSpot {
        const spots = this.getSpots();
        const map = project.map?.trim() ?? 'auto';
        if (map !== '' && map !== 'auto') {
            const byId = spots.find((s) => s.id === map) ?? spots.find((s) => normalizeName(s.title) === normalizeName(map));
            if (byId !== undefined)
                return byId;
            const byScene = spots.filter((s) => s.scene === map);
            if (byScene.length > 0)
                return byScene[Math.floor(Math.random() * byScene.length)];
            // A scene that isn't in the catalogue: film where noclip starts.
            return { id: map, title: map, scene: map, tags: [] };
        }
        if (spots.length === 0)
            throw new Error('Le catalogue de maps est vide : choisis une map avec « # map: … » ou garde un point de vue avec 📌.');
        const mood = (project.mood ?? []).map(normalizeName);
        const scored = spots.map((s) => {
            const tags = s.tags.map(normalizeName);
            const score = mood.filter((m) => tags.some((t) => t.includes(m) || m.includes(t))).length;
            return { s, score: score + Math.random() * 0.5 };
        }).sort((a, b) => b.score - a.score);
        return scored[0].s;
    }

    private currentSceneId(): string | null {
        const main = (window as any).main;
        return main?.currentSceneDesc ? main.sceneDatabase?.getSceneDescId?.(main.currentSceneDesc) ?? GlobalSaveManager.getCurrentSceneDescId() : null;
    }

    private async loadSpot(spot: MapSpot): Promise<void> {
        const main = (window as any).main;
        const viewer = this.host.getViewer()!;
        if (this.currentSceneId() !== spot.scene) {
            this.host.setMessage(`Réalisateur : chargement de la map ${spot.title}…`);
            window.location.hash = `#${spot.scene}`;
            await waitFor(() => this.currentSceneId() === spot.scene && main.loadingSceneDesc === null && viewer.scene !== null, 180000, 'chargement de la map');
        }
        await waitFor(() => main.dataFetcher === undefined || main.dataFetcher.requests.length === 0, 180000, 'téléchargement de la map');
        await nextFrames(10);
        if (spot.camera !== undefined) {
            mat4.copy(viewer.camera.worldMatrix, spot.camera as unknown as mat4);
            if (spot.fovY !== undefined)
                viewer.camera.fovY = spot.fovY;
            viewer.camera.worldMatrixUpdated();
            viewer.cameraController?.cameraUpdateForced();
        }
        // Let the depth snapshot catch up with the view, for the ground picking.
        await nextFrames(20);
    }

    private async decodeAudio(files: Map<string, Blob>, name: string): Promise<AudioBuffer> {
        const key = [...files.keys()].find((k) => k === name) ?? [...files.keys()].find((k) => normalizeName(k) === normalizeName(name));
        if (key === undefined)
            throw new Error(`Fichier audio « ${name} » introuvable.`);
        const ctx = new OfflineAudioContext(2, 1, SAMPLE_RATE);
        return ctx.decodeAudioData(await files.get(key)!.arrayBuffer());
    }

    // Times every line from its recording and builds the full sound track.
    private async buildTimeline(project: DirectorProject, audioFiles: Map<string, Blob>): Promise<{ audio: AudioBuffer, duration: number, envelopes: Uint8Array[] }> {
        const lead = project.lead ?? 0.4, tail = project.tail ?? 0.9;
        let gap = project.gap ?? 0.25;
        const lines = project.lines;
        const names = [...audioFiles.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        const pieces: { buf: AudioBuffer, from: number, to: number }[] = [];

        const single = project.audio ?? (names.length === 1 && lines.every((l) => l.audio === undefined) ? names[0] : undefined);
        if (single !== undefined && lines.every((l) => l.audio === undefined)) {
            const buf = await this.decodeAudio(audioFiles, single);
            const segments = splitOnSilences(buf, lines.map((l) => Math.max(l.text.length, 4)));
            // Played back to back, the pieces give the recording as it was.
            for (const seg of segments)
                pieces.push({ buf, from: seg.start, to: seg.end });
            gap = project.gap ?? 0;
        } else {
            if (lines.some((l) => l.audio === undefined) && names.length < lines.length)
                throw new Error(`Il y a ${lines.length} répliques mais ${names.length} fichiers audio. Donne un fichier par réplique (dans l'ordre de leur nom), ou un seul fichier pour tout.`);
            for (let i = 0; i < lines.length; i++) {
                const buf = await this.decodeAudio(audioFiles, lines[i].audio ?? names[i]);
                const env = envelope(buf);
                // Trim the silence ElevenLabs leaves around each line.
                const threshold = percentile(env, 0.9) * 0.05;
                let a = 0, b = env.length - 1;
                while (a < b && env[a] < threshold) a++;
                while (b > a && env[b] < threshold) b--;
                pieces.push({ buf, from: Math.max(0, a * HOP - 0.03), to: Math.min(buf.duration, (b + 1) * HOP + 0.08) });
            }
        }

        let t = lead;
        for (let i = 0; i < lines.length; i++) {
            lines[i].start = t;
            lines[i].end = t + (pieces[i].to - pieces[i].from);
            t = lines[i].end! + gap;
        }
        const duration = lines[lines.length - 1].end! + tail;

        const ctx = new OfflineAudioContext(2, Math.ceil(duration * SAMPLE_RATE), SAMPLE_RATE);
        for (let i = 0; i < lines.length; i++) {
            const src = ctx.createBufferSource();
            src.buffer = pieces[i].buf;
            src.connect(ctx.destination);
            src.start(lines[i].start!, pieces[i].from, pieces[i].to - pieces[i].from);
        }
        const audio = await ctx.startRendering();
        const envelopes = lines.map((l) => mouthTrack(envelope(audio, l.start!, l.end!)));
        return { audio, duration, envelopes };
    }

    private castOf(project: DirectorProject): DirectorCastMember[] {
        const cast = [...(project.cast ?? [])];
        for (const line of project.lines)
            if (!cast.some((c) => normalizeName(c.id) === normalizeName(line.who)))
                cast.push({ id: line.who });
        return cast;
    }

    private async placeCast(project: DirectorProject, spot: MapSpot): Promise<{ actors: MiiActor[], size: number, toCamera: vec3, right: vec3 }> {
        const layer = this.host.getLayer()!, viewer = this.host.getViewer()!;
        const cast = this.castOf(project);
        const entries = cast.map((c) => {
            const entry = this.host.findLibraryEntry(c.mii ?? c.id);
            if (entry === undefined || entry.model === undefined || entry.object)
                throw new Error(`Pas de Mii « ${c.mii ?? c.id} » dans « Mes Mii et objets ». Mii disponibles : ${this.host.libraryNames().join(', ') || 'aucun'}.`);
            return entry;
        });

        const m = viewer.camera.worldMatrix;
        const eye = vec3.fromValues(m[12], m[13], m[14]);
        let ground: [number, number, number] | null = null;
        for (const y of [-0.25, -0.45, 0, -0.65]) {
            ground = layer.pickScenery(0, y, spot.miiSize ?? 0);
            if (ground !== null)
                break;
        }
        if (ground === null)
            throw new Error('Pas de sol visible au centre de l\'écran pour poser les Mii. Choisis un autre point de vue.');
        const g = vec3.fromValues(ground[0], ground[1], ground[2]);
        const size = spot.miiSize ?? vec3.distance(eye, g) * 0.2;

        const toCamera = vec3.sub(vec3.create(), eye, g);
        toCamera[1] = 0;
        if (vec3.length(toCamera) < 1e-6)
            vec3.set(toCamera, -m[8], 0, -m[10]);
        vec3.normalize(toCamera, toCamera);
        const right = vec3.cross(vec3.create(), toCamera, vec3.fromValues(0, 1, 0));
        vec3.normalize(right, right);

        // Keep what was placed on this map before, in case it was hand-made.
        const sceneId = this.currentSceneId();
        if (sceneId !== null && layer.actors.length > 0 && window.localStorage.getItem(`MiiStudio_Backup_${sceneId}`) === null)
            window.localStorage.setItem(`MiiStudio_Backup_${sceneId}`, JSON.stringify(layer.actors.map((a) => a.state)));
        layer.clearActors();
        const actors: MiiActor[] = [];
        const n = entries.length;
        const gap = size * (n === 2 ? 0.95 : 0.85);
        for (let i = 0; i < n; i++) {
            const offset = (i - (n - 1) / 2) * gap;
            // Spread on a slight arc so everyone stays visible.
            const back = n > 2 ? -Math.abs(offset) * 0.25 : 0;
            const pos = vec3.scaleAndAdd(vec3.create(), g, right, offset);
            vec3.scaleAndAdd(pos, pos, toCamera, back);
            // Face the middle of the group, turned toward the camera.
            const look = vec3.create();
            if (n === 1)
                vec3.copy(look, toCamera);
            else {
                vec3.scale(look, right, offset > 0 ? -1 : offset < 0 ? 1 : 0);
                vec3.scaleAndAdd(look, look, toCamera, n === 2 ? 0.75 : 1.2);
            }
            const yaw = Math.atan2(look[0], look[2]) * 180 / Math.PI;
            const entry = entries[i];
            const state: MiiActorState = {
                name: entry.name, data: '', gender: 0, favoriteColor: 0, height: 64, build: 64,
                bodyModel: 'miitomo', position: [pos[0], pos[1], pos[2]], yaw, size, visible: true,
                steps: [{ time: 0, animation: 'Wait', expression: 'normal' }],
                model: entry.model, faces: { ...entry.faces },
            };
            const actor = await this.host.addActorState(state);
            layer.dropToGround(actor);
            actors.push(actor);
        }
        return { actors, size, toCamera, right };
    }

    private buildSequences(project: DirectorProject, actors: MiiActor[], envelopes: Uint8Array[], duration: number): void {
        const cast = this.castOf(project);
        const indexOf = (who: string) => cast.findIndex((c) => normalizeName(c.id) === normalizeName(who));
        const rand = mulberry32(project.lines.length * 7919 + Math.round(duration * 1000));

        for (let a = 0; a < actors.length; a++) {
            const actor = actors[a];
            const has = new Set(actor.getExpressionIds());
            const face = (e: string | undefined, fallback: string) => (e !== undefined && has.has(e)) ? e : fallback;
            const base = face(cast[a].emotion, 'normal');

            // Blinks while not talking, every 2.5 to 5 s.
            const blinks: number[] = [];
            for (let t = 0.8 + rand() * 2; t < duration; t += 2.5 + rand() * 2.5)
                blinks.push(t);

            const steps: MiiStep[] = [];
            const total = Math.ceil(duration * STEP_RATE);
            for (let f = 0; f <= total; f++) {
                const t = f / STEP_RATE;
                let animation = 'Wait', expression = base;
                let speaking = false;
                // The line in progress (or the last one said), for reactions.
                let current = -1;
                for (let i = 0; i < project.lines.length; i++)
                    if (project.lines[i].start! - 0.15 <= t)
                        current = i;
                if (current >= 0) {
                    const line = project.lines[current];
                    const speaker = indexOf(line.who) === a;
                    const active = t <= line.end! + 0.35;
                    if (speaker && active) {
                        speaking = true;
                        animation = line.pose ?? 'Wait';
                        const emo = face(line.emotion, base);
                        expression = emo;
                        const k = Math.floor((t - line.start!) / HOP);
                        const track = envelopes[current];
                        if (k >= 0 && k < track.length && track[k]) {
                            const open = openMouthOf(emo);
                            expression = open !== null && has.has(open) ? open : (has.has('normal_open_mouth') ? 'normal_open_mouth' : emo);
                        }
                    } else if (!speaker && line.reaction !== undefined && active) {
                        expression = face(line.reaction, base);
                    }
                }
                if (!speaking && blinks.some((b) => t >= b && t < b + 0.13) && has.has('blink'))
                    expression = 'blink';
                const prev = steps[steps.length - 1];
                if (prev === undefined || prev.animation !== animation || prev.expression !== expression)
                    steps.push({ time: Math.round(t * 1000) / 1000, animation, expression });
            }
            steps[0].time = 0;
            actor.state.steps = steps;
        }
    }

    private planShots(project: DirectorProject, actorCount: number, duration: number): Shot[] {
        const cast = this.castOf(project);
        const shots: Shot[] = [];
        let side = 1;
        project.lines.forEach((line, i) => {
            const subject = Math.max(0, cast.findIndex((c) => normalizeName(c.id) === normalizeName(line.who)));
            // Alone on screen (a narrator): alternate wide and close so the image keeps moving.
            const auto: 'wide' | 'close' = actorCount === 1 ? (i % 2 === 0 ? 'wide' : 'close') : (i === 0 ? 'wide' : 'close');
            const kind: 'wide' | 'close' = line.shot === 'wide' || line.shot === 'close' ? line.shot : auto;
            // Long lines on a close-up: come back to the wide shot after a while.
            const start = i === 0 ? 0 : line.start! - 0.12;
            const prev = shots[shots.length - 1];
            if (prev !== undefined && prev.kind === kind && prev.subject === subject && (kind === 'close' || actorCount > 1))
                return;
            side = -side;
            shots.push({ start, end: 0, kind, subject, side });
        });
        for (let i = 0; i < shots.length; i++)
            shots[i].end = i + 1 < shots.length ? shots[i + 1].start : duration;
        return shots;
    }

    private drawSubtitles(project: DirectorProject, ctx: CanvasRenderingContext2D, w: number, h: number, timeMs: number): void {
        const t = timeMs / 1000;
        const line = project.lines.find((l) => t >= l.start! && t <= l.end! + 0.15);
        if (line === undefined || line.text === '')
            return;
        const chunks = wordChunks(line.text);
        const weights = chunks.map((c) => c.length + 4);
        const total = weights.reduce((a, b) => a + b, 0);
        let acc = 0, chunk = chunks[chunks.length - 1];
        const k = (t - line.start!) / Math.max(line.end! - line.start!, 0.01);
        for (let i = 0; i < chunks.length; i++) {
            acc += weights[i] / total;
            if (k < acc) { chunk = chunks[i]; break; }
        }
        const fontSize = Math.round(Math.min(w, h) * 0.075);
        ctx.font = `900 ${fontSize}px "Arial Black", "Segoe UI Black", Impact, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        const y = h * (h > w ? 0.7 : 0.84);
        const text = chunk.toUpperCase();
        ctx.lineWidth = fontSize * 0.22;
        ctx.strokeStyle = 'black';
        ctx.strokeText(text, w / 2, y, w * 0.9);
        ctx.fillStyle = 'white';
        ctx.fillText(text, w / 2, y, w * 0.9);
    }

    // Everything but the recording: map, Miis, sequences and camera plan.
    public async prepare(scriptOrProject: string | DirectorProject, audio: File[] | Map<string, Blob>): Promise<Plan> {
        const layer = this.host.getLayer(), viewer = this.host.getViewer();
        if (layer === null || viewer === null)
            throw new Error('Le site n\'est pas prêt.');
        const project = typeof scriptOrProject === 'string' ? parseScript(scriptOrProject) : scriptOrProject;
        const files = audio instanceof Map ? audio : new Map(audio.map((f) => [f.name, f as Blob]));
        if (files.size === 0)
            throw new Error('Ajoute la voix : un fichier audio par réplique, ou un seul pour tout le dialogue.');

        this.host.setMessage('Réalisateur : analyse de la voix…');
        const { audio: mix, duration, envelopes } = await this.buildTimeline(project, files);
        const spot = this.pickSpot(project);
        await this.loadSpot(spot);
        this.host.setMessage(`Réalisateur : placement des Mii sur ${spot.title}…`);
        const { actors, size, toCamera, right } = await this.placeCast(project, spot);
        this.buildSequences(project, actors, envelopes, duration);
        const shots = this.planShots(project, actors.length, duration);
        const plan: Plan = { project, spot, duration, audio: mix, actors, shots, size, toCamera, right };
        this.lastPlan = plan;
        layer.resetClock();
        this.host.sceneChanged();
        this.host.setMessage(`Réalisateur : scène prête sur ${spot.title} (${duration.toFixed(1)} s, ${shots.length} plans).`);
        return plan;
    }

    private aspectOf(project: DirectorProject): number {
        return project.format === 'landscape' ? 16 / 9 : 9 / 16;
    }

    // Plays the scene in the window with its camera and sound, without recording.
    public async preview(plan: Plan | null = this.lastPlan): Promise<void> {
        const layer = this.host.getLayer(), viewer = this.host.getViewer();
        if (plan === null || layer === null || viewer === null || this.previewing)
            return;
        this.previewing = true;
        const cam = new DirectorCamera(viewer, plan, viewer.canvas.width / viewer.canvas.height);
        const savedController = viewer.cameraController;
        viewer.cameraController = null;
        const ctx = new AudioContext();
        const src = ctx.createBufferSource();
        src.buffer = plan.audio;
        src.connect(ctx.destination);
        layer.resetClock();
        layer.playing = true;
        src.start();
        // The page clock, not the audio one: a page that wasn't clicked yet can't start sound.
        const t0 = performance.now();
        try {
            await new Promise<void>((resolve) => {
                const tick = () => {
                    const t = (performance.now() - t0) / 1000;
                    if (!this.previewing || t >= plan.duration)
                        return resolve();
                    layer.clock = t;
                    cam.setElapsedTime(t * 1000);
                    requestAnimationFrame(tick);
                };
                tick();
            });
        } finally {
            src.stop();
            ctx.close();
            this.previewing = false;
            if (savedController !== null)
                viewer.setCameraController(savedController);
        }
    }

    public stop(): void {
        this.previewing = false;
        if (this.recorder !== null)
            this.recorder.aborted = true;
    }

    public async record(plan: Plan | null = this.lastPlan, onProgress?: (f: number) => void, download: boolean = true): Promise<{ buffer: ArrayBuffer, filename: string, mimeType: string } | null> {
        const layer = this.host.getLayer(), viewer = this.host.getViewer();
        if (plan === null || layer === null || viewer === null)
            throw new Error('Prépare d\'abord la scène.');
        if (typeof VideoEncoder === 'undefined')
            throw new Error('Ton navigateur ne sait pas encoder de vidéo (essaie Chrome ou Edge).');
        const project = plan.project;
        const portrait = project.format !== 'landscape';
        const width = portrait ? 1080 : 1920, height = portrait ? 1920 : 1080;
        const cam = new DirectorCamera(viewer, plan, width / height);
        const title = (project.title ?? 'Short').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Short';
        this.recorder = new VideoRecorder(viewer, cam, {
            width, height, framerate: project.framerate ?? 30, supersample: project.supersample ?? this.host.supersample(),
            filenamePrefix: title, audio: plan.audio, download,
            drawOverlay: project.subtitles === false ? undefined : (ctx, w, h, t) => this.drawSubtitles(project, ctx, w, h, t),
            onProgress: (f) => { onProgress?.(f); this.host.setMessage(`Réalisateur : tournage… ${Math.round(f * 100)} %`); },
        });
        const savedController = viewer.cameraController;
        const savedTimeScale = viewer.sceneTimeScale;
        viewer.cameraController = null;
        viewer.externalControl = true;
        viewer.sceneTimeScale = 1;
        layer.playing = true;
        try {
            await this.recorder.render();
            this.lastVideo = this.recorder.aborted ? null : this.recorder.result;
            this.host.setMessage(this.recorder.aborted ? 'Réalisateur : tournage annulé.' : `Réalisateur : vidéo prête (${this.lastVideo?.filename}).`);
            return this.lastVideo;
        } finally {
            viewer.externalControl = false;
            viewer.sceneTimeScale = savedTimeScale;
            if (savedController !== null)
                viewer.setCameraController(savedController);
            this.recorder = null;
        }
    }

    // Script + voice to finished video, in one go.
    public async make(scriptOrProject: string | DirectorProject, audio: File[] | Map<string, Blob>, download: boolean = true) {
        if (this.busy)
            throw new Error('Le réalisateur est déjà en train de travailler.');
        this.busy = true;
        try {
            const plan = await this.prepare(scriptOrProject, audio);
            return await this.record(plan, undefined, download);
        } finally {
            this.busy = false;
        }
    }
}
