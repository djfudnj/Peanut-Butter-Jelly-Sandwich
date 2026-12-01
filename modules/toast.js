// toast.js - 토스트 (구 티키타카)
// 프롬프트가 만들어지기 직전에
//   1) 각 메시지 앞에 시간 스탬프를 붙이고 (프롬프트 사본에만 적용)
//   2) 답장 간격이 길면 "이만큼 지났다"는 알림을 시스템 메시지로 끼워 넣는다.
// 설정: getAllSettings().toast
// 의존: settings.js, butterknife.js

import { getAllSettings, saveSettings } from './settings.js';
import { registerInterceptor } from './butterknife.js';

const KEY = 'toast';
const PROMPT_SLOT = 'msg_gap_awareness';   // 예전 단독 확장과 같은 슬롯 이름 유지
const REALTIME_SLOT = 'pbj_toast_realtime'; // 리얼타임 현재 시간 프롬프트 슬롯

// setExtensionPrompt에 넘길 값들 (숫자만 있으면 나중에 못 알아봄)
const IN_PROMPT = 0;      // After Main Prompt / Story String
const IN_CHAT = 1;        // In-chat @ Depth
const BEFORE_PROMPT = 2;  // Before Main Prompt / Story String
const ROLE_SYSTEM = 0;

const DEFAULTS = {
    // 공통 (캐릭터/그룹별 활성화 및 시간대)
    enabledTargets: {},  // { [characterAvatar | "group:<id>"]: true | false }
    targetTimezones: {}, // { [characterAvatar | "group:<id>"]: "America/New_York" } — 비어 있으면 기기 로컬 시간

    // 1. Message Gap
    gapNotice: true,
    minGapSec: 1800, // 30분
    minGapUnit: 'min',
    gapPos: IN_CHAT,
    gapDepth: 0,
    gapRole: ROLE_SYSTEM,
    tplUserDelay:
        "[Notice: {{user}} replied {{gap}} after {{char}}'s last message.]",
    tplSelfContinuous:
        "[Notice: {{user}} has NOT replied to {{char}}'s last message. {{gap}} have passed since then. " +
        "The next message is a consecutive message from {{char}} alone, following {{char}}'s previous message.]",

    // 2. Real-Time
    realtime: true,
    realtimePos: IN_CHAT,
    realtimeDepth: 4,
    realtimeRole: ROLE_SYSTEM,
    realtimeTpl: '[current time: {{time}} {{date}}]',

    // 3. Prompt Timestamps
    stamp: false,
    stampFormat: 'YYYY-MM-DD ddd HH:mm',
    stampLastN: 20, // 0 = 전부
    stripEchoedStamp: false,

    // 4. Other Settings
    defaultEnabled: false,      // 따로 껐켰 설정 안 한 캐릭터의 기본값 (기본 꺼짐)
    defaultEnabledGroup: false, // 따로 껐켰 설정 안 한 그룹의 기본값 (기본 꺼짐)
    ignoreSlashCommands: true,
};

// 자주 쓰는 주요 시간대 (구형 모바일 브라우저 폴백 겸용)
const COMMON_TIMEZONES = [
    ['Asia/Seoul', 'Seoul (Asia/Seoul)'],
    ['Asia/Tokyo', 'Tokyo (Asia/Tokyo)'],
    ['America/New_York', 'New York (America/New_York)'],
    ['America/Chicago', 'Chicago (America/Chicago)'],
    ['America/Denver', 'Denver (America/Denver)'],
    ['America/Los_Angeles', 'Los Angeles (America/Los_Angeles)'],
    ['America/Toronto', 'Toronto (America/Toronto)'],
    ['America/Vancouver', 'Vancouver (America/Vancouver)'],
    ['Pacific/Honolulu', 'Honolulu (Pacific/Honolulu)'],
    ['Europe/London', 'London (Europe/London)'],
    ['Europe/Paris', 'Paris (Europe/Paris)'],
    ['Europe/Berlin', 'Berlin (Europe/Berlin)'],
    ['Europe/Rome', 'Rome (Europe/Rome)'],
    ['Europe/Madrid', 'Madrid (Europe/Madrid)'],
    ['Europe/Moscow', 'Moscow (Europe/Moscow)'],
    ['Asia/Shanghai', 'Shanghai / Beijing (Asia/Shanghai)'],
    ['Asia/Hong_Kong', 'Hong Kong (Asia/Hong_Kong)'],
    ['Asia/Taipei', 'Taipei (Asia/Taipei)'],
    ['Asia/Singapore', 'Singapore (Asia/Singapore)'],
    ['Asia/Bangkok', 'Bangkok (Asia/Bangkok)'],
    ['Asia/Dubai', 'Dubai (Asia/Dubai)'],
    ['Australia/Sydney', 'Sydney (Australia/Sydney)'],
    ['Pacific/Auckland', 'Auckland (Pacific/Auckland)'],
    ['UTC', 'UTC'],
];

const ctx = () => SillyTavern.getContext();
const getMoment = () => SillyTavern.libs?.moment ?? window.moment;


/* ---------- 1. 설정 ---------- */

// 저장 객체 자체를 돌려줘야 saveSettings()가 변경분을 저장함.
// (복사본을 만들면 저장이 안 되니까 빠진 키만 제자리에서 채운다)
function getSettings() {
    const pantry = getAllSettings();
    if (!pantry[KEY]) pantry[KEY] = {};
    const s = pantry[KEY];
    for (const [k, v] of Object.entries(DEFAULTS)) {
        if (s[k] === undefined) s[k] = typeof v === 'object' && v !== null ? JSON.parse(JSON.stringify(v)) : v; // structuredClone 은 구형 Safari 에 없음
    }
    if (!s.enabledTargets || typeof s.enabledTargets !== 'object') s.enabledTargets = {};
    if (!s.targetTimezones || typeof s.targetTimezones !== 'object') s.targetTimezones = {};
    return s;
}

// 현재 열린 캐릭터 또는 그룹 식별 (Bind a Few More 와 동일한 키 규칙)
function getTarget() {
    const c = ctx();
    if (c.groupId) {
        const group = c.groups?.find((g) => String(g.id) === String(c.groupId));
        return { key: `group:${c.groupId}`, name: group?.name ?? `Group ${c.groupId}`, isGroup: true };
    }
    if (c.characterId !== undefined && c.characterId !== null) {
        const ch = c.characters?.[c.characterId];
        if (ch?.avatar) return { key: ch.avatar, name: ch.name, isGroup: false };
    }
    return null;
}

function isTargetEnabled(target = getTarget()) {
    if (!target) return false;
    const s = getSettings();
    const val = s.enabledTargets[target.key];
    if (val !== undefined) return !!val;
    return target.isGroup ? !!s.defaultEnabledGroup : !!s.defaultEnabled;
}

function setTargetEnabled(target, on) {
    if (!target) return;
    getSettings().enabledTargets[target.key] = !!on;
    saveSettings();
}

function getTargetTzConfig(target = getTarget()) {
    if (!target) return { enabled: false, tz: '' };
    const raw = getSettings().targetTimezones[target.key];
    if (typeof raw === 'string') return { enabled: !!raw, tz: raw };
    return { enabled: !!raw?.enabled, tz: raw?.tz || '' };
}

function getTargetTimezone(target = getTarget()) {
    const cfg = getTargetTzConfig(target);
    return cfg.enabled ? cfg.tz : '';
}

function setTargetTzConfig(target, patch) {
    if (!target) return;
    const next = { ...getTargetTzConfig(target), ...patch };
    const map = getSettings().targetTimezones;
    if (!next.enabled && !next.tz) delete map[target.key];
    else map[target.key] = next;
    saveSettings();
}


/* ---------- 1-2. 시간대 변환 (Intl.DateTimeFormat — 써머타임 자동 반영) ---------- */

function getLocalTimezone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

// 타임존별 DateTimeFormat 인스턴스 캐시 (메시지마다 재생성 방지)
const zonedFmtCache = new Map();
function getZonedFormatter(tz) {
    let fmt = zonedFmtCache.get(tz);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false, // hourCycle 미지원 구형 엔진 대비 (자정이 24로 나오면 아래에서 0으로 보정)
        });
        zonedFmtCache.set(tz, fmt);
    }
    return fmt;
}

// Date 객체를 지정한 IANA 타임존의 현지 시각 moment 객체로 변환한다 (써머타임 자동 적용)
function toZonedMoment(dateOrMoment, tz) {
    const moment = getMoment();
    const m = moment.isMoment(dateOrMoment) ? dateOrMoment : moment(dateOrMoment);
    if (!tz) return m;
    try {
        const parts = getZonedFormatter(tz).formatToParts(m.toDate());
        const get = (type) => Number(parts.find((p) => p.type === type)?.value ?? 0);
        const hour = get('hour') === 24 ? 0 : get('hour');
        // UTC 로 만들어야 기기 로컬 시간대의 써머타임 공백에 걸려 1시간 밀리는 일이 없다 (format 전용 값)
        return moment.utc([get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second')]);
    } catch {
        return m;
    }
}

// 옵션 조합별 Intl.DateTimeFormat 캐시 (생성 비용이 커서 tz+옵션마다 한 번만 만든다)
const optFmtCache = new Map();
function formatWithTz(tz, opts, date) {
    const key = `${tz}|${JSON.stringify(opts)}`;
    let fmt = optFmtCache.get(key);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts });
        optFmtCache.set(key, fmt);
    }
    return fmt.format(date);
}

// 지정한 타임존의 현재 시각으로 날짜/시간 매크로를 치환한다
// (잘못된 tz 여도 던지지 않고 기기 시간대로 되돌려, 생성이 막히지 않게 한다)
function applyTimezoneMacros(tpl, tz) {
    const localTz = getLocalTimezone();
    if (!tz) return tpl.replaceAll('{{timezone}}', localTz);

    try {
        const now = new Date();
        const zoned = toZonedMoment(now, tz);
        const vars = {
            timezone: tz,
            time: formatWithTz(tz, { hour: 'numeric', minute: '2-digit', hour12: true }, now),
            date: formatWithTz(tz, { year: 'numeric', month: 'long', day: 'numeric' }, now),
            weekday: formatWithTz(tz, { weekday: 'long' }, now),
            isotime: zoned.format('HH:mm'),
            isodate: zoned.format('YYYY-MM-DD'),
        };
        let out = tpl;
        for (const [k, v] of Object.entries(vars)) {
            out = out.replaceAll(`{{${k}}}`, v);
        }
        return out.replace(/\{\{datetimeformat\s+([^}]+)\}\}/gi, (_m, f) => zoned.format(f.trim()));
    } catch {
        return tpl.replaceAll('{{timezone}}', localTz);
    }
}

// 설정 UI 미리보기용 현재 시각 문자열 (써머타임 약어 포함)
function formatTzPreview(tz) {
    try {
        const text = formatWithTz(
            tz || getLocalTimezone(),
            {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                weekday: 'short',
                hour: '2-digit',
                minute: '2-digit',
                timeZoneName: 'short',
            },
            new Date(),
        );
        return `Current time: ${text}`;
    } catch {
        return '';
    }
}

// 예전 확장 설정은 토스트 설정이 아직 채워지기 전 딱 한 번만 가져온다
// (settings.js 의 loadSettings() 가 먼저 { enabled: true } 를 넣어 두므로 gapNotice 키 존재 여부로 판별)
function migrateOldSettings() {
    const pantry = getAllSettings();
    if (pantry[KEY]?.gapNotice !== undefined) return;
    const old = ctx().extensionSettings?.[PROMPT_SLOT];
    if (!old || typeof old !== 'object') return;
    pantry[KEY] = { ...pantry[KEY], ...JSON.parse(JSON.stringify(old)) };
    saveSettings();
}


/* ---------- 2. 메시지 시간 읽기 ---------- */

// 슬래시 명령어로 만들어진 메시지 (/sendas, /comment, /sys 등)
const SLASH_MODEL = 'slash command';
const isSlashMade = (m) =>
    !!m && !m.is_user && !!m.extra && (m.extra.model === SLASH_MODEL || m.extra.type === 'comment');

// 숨김(/hide), 시스템 메시지는 항상 제외. 슬래시 명령어 메시지는 ignoreSlashCommands 설정을 따른다
const isExcluded = (m, s = getSettings()) =>
    !m || m.is_system || (s.ignoreSlashCommands && isSlashMade(m));

// send_date 파싱 결과 캐시 (원문 -> epoch ms | null). 같은 메시지를 매 생성마다 다시 파싱하지 않는다.
const timeCache = new Map();

// 확실한 형식부터 엄격하게 시도하고, 관대한 new Date() 는 맨 마지막에 둔다
// (먼저 두면 알 수 없는 문자열이 엉뚱한 시각으로 '유효하게' 읽힐 수 있음)
function parseSendDate(raw) {
    const moment = getMoment();
    if (typeof raw === 'number') {
        const t = moment(raw);
        return t.isValid() ? t : null;
    }
    const str = String(raw);

    // 구버전: "2024-1-1 @12h 30m 15s 123ms"
    const legacy = str.match(/(\d{4})-(\d+)-(\d+) @(\d+)h (\d+)m (\d+)s/);
    if (legacy) {
        const t = moment([+legacy[1], +legacy[2] - 1, +legacy[3], +legacy[4], +legacy[5], +legacy[6]]);
        if (t.isValid()) return t;
    }

    const attempts = [
        () => moment(str, moment.ISO_8601, true),
        () => moment(str, 'LL LT'), // "January 1, 2024 12:30pm"
        () => moment(new Date(str)),
    ];
    for (const attempt of attempts) {
        const t = attempt();
        if (t?.isValid()) return t;
    }
    return null;
}

function getTime(msg) {
    const raw = msg?.send_date;
    if (!raw) return null;
    let ms = timeCache.get(raw);
    if (ms === undefined) {
        const t = parseSendDate(raw);
        ms = t ? t.valueOf() : null;
        if (timeCache.size >= 5000) timeCache.clear();
        timeCache.set(raw, ms);
    }
    return ms === null ? null : getMoment()(ms);
}


/* ---------- 3. 간격 문장 만들기 ---------- */

// 3700초 -> "1 hour", 90000초 -> "1 day 1 hour"
function formatGap(totalSec) {
    const sec = Math.max(0, Math.round(totalSec));
    const days = Math.floor(sec / 86400);
    const hours = Math.floor((sec % 86400) / 3600);
    const mins = Math.floor((sec % 3600) / 60);

    const unit = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
    const parts = [];
    if (days) parts.push(unit(days, 'day'));
    if (hours) parts.push(unit(hours, 'hour'));
    if (mins && !days) parts.push(unit(mins, 'minute')); // 며칠 단위면 분은 생략

    return parts.length ? parts.join(' ') : unit(sec, 'second');
}

// {{gap}} 같은 우리 변수를 먼저 치환하고, {{user}} 등은 ST에게 맡긴다
function fillTemplate(tpl, vars) {
    let out = tpl;
    for (const [k, v] of Object.entries(vars)) {
        out = out.replaceAll(`{{${k}}}`, v);
    }
    const c = ctx();
    return c.substituteParams ? c.substituteParams(out) : out;
}


/* ---------- 4. 인터셉터 ---------- */

const VALID_POS = [BEFORE_PROMPT, IN_PROMPT, IN_CHAT];

// 위치/Depth/Role 설정값을 검증해 setExtensionPrompt 인자로 만든다 (Message Gap / Real-Time 공용)
function slotParams(s, posKey, depthKey, roleKey) {
    const pos = VALID_POS.includes(Number(s[posKey])) ? Number(s[posKey]) : IN_CHAT;
    return {
        pos,
        depth: Math.max(0, Number(s[depthKey]) || 0),
        role: Number(s[roleKey]) || 0,
    };
}

function setNote(text, s = getSettings()) {
    const { pos, depth, role } = slotParams(s, 'gapPos', 'gapDepth', 'gapRole');
    ctx().setExtensionPrompt(PROMPT_SLOT, text, pos, depth, false, role);
}

function setRealtime(text, s = getSettings(), tz = '') {
    const c = ctx();
    const { pos, depth, role } = slotParams(s, 'realtimePos', 'realtimeDepth', 'realtimeRole');
    const zonedText = text ? applyTimezoneMacros(text, tz) : '';
    const resolved = zonedText && c.substituteParams ? c.substituteParams(zonedText) : zonedText;
    c.setExtensionPrompt(REALTIME_SLOT, resolved, pos, depth, false, role);
}

// 각 메시지 앞에 시간 붙이기. chat은 프롬프트용 사본이라 원본 채팅은 안 바뀐다.
// (moment.js에서 [...]는 리터럴 이스케프라, 사용자가 대괄호로 감싸 입력한 경우에도 날짜가 정상 치환되게 처리)
function formatStamp(zoned, fmt) {
    if (fmt.startsWith('[') && fmt.endsWith(']') && fmt.length > 2) {
        return `[${zoned.format(fmt.slice(1, -1))}]`;
    }
    return zoned.format(fmt);
}

// 스탬프 문자열 캐시 (send_date -> 완성된 문자열). 과거 메시지의 시각은 안 바뀌니
// tz/포맷이 그대로면 매 생성마다 다시 계산할 필요가 없다.
const stampCache = new Map();
let stampCacheKey = '';

function getStampText(msg, tz, fmt) {
    const raw = msg.send_date;
    if (!raw) return '';
    const key = `${tz}|${fmt}`;
    if (key !== stampCacheKey) {
        stampCache.clear();
        stampCacheKey = key;
    }
    let text = stampCache.get(raw);
    if (text === undefined) {
        const t = getTime(msg);
        text = t ? formatStamp(toZonedMoment(t, tz), fmt) : '';
        if (stampCache.size >= 5000) stampCache.clear();
        stampCache.set(raw, text);
    }
    return text;
}

function addStamps(chat, s, tz = '') {
    const n = Math.floor(Number(s.stampLastN)) || 0;
    const start = n > 0 ? Math.max(0, chat.length - n) : 0;
    const fmt = String(s.stampFormat ?? '') || DEFAULTS.stampFormat; // 빈 포맷이면 moment 기본(ISO)이 찍히는 걸 방지
    for (let i = start; i < chat.length; i++) {
        const msg = chat[i];
        if (isExcluded(msg, s) || typeof msg.mes !== 'string' || !msg.mes) continue; // 빈 메시지에 스탬프만 남는 것 방지
        const stamp = getStampText(msg, tz, fmt);
        if (stamp) msg.mes = `${stamp}\n${msg.mes}`;
    }
}

// moment.js 포맷 문자열을 정규식 패턴으로 변환 (AI가 따라 출력한 타임스탬프 제거용)
// 맨 앞 \[...\] 는 moment 의 리터럴 이스케이프 (예: "YYYY-MM-DD [at] HH:mm")
const STAMP_TOKEN_RE =
    /\[[^\]]*\]|YYYY|YY|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|SSS|A|a|ZZ|Z|\s+|./g;
const STAMP_TOKEN_MAP = {
    YYYY: '\\d{4}',
    YY: '\\d{2}',
    MMMM: '[A-Za-z가-힣]+',
    MMM: '[A-Za-z가-힣]{1,4}\\.?',
    MM: '(?:0[1-9]|1[0-2])',
    M: '(?:1[0-2]|[1-9])',
    Do: '(?:3[01]|[12]\\d|[1-9])(?:st|nd|rd|th)?',
    DD: '(?:0[1-9]|[12]\\d|3[01])',
    D: '(?:3[01]|[12]\\d|[1-9])',
    dddd: '[A-Za-z가-힣]+',
    ddd: '[A-Za-z가-힣]{1,4}\\.?',
    dd: '[A-Za-z가-힣]{1,2}',
    d: '[0-6]',
    HH: '(?:[01]\\d|2[0-3])',
    H: '(?:2[0-3]|1\\d|\\d)',
    hh: '(?:0[1-9]|1[0-2])',
    h: '(?:1[0-2]|[1-9])',
    mm: '[0-5]\\d',
    m: '[0-5]?\\d',
    ss: '[0-5]\\d',
    s: '[0-5]?\\d',
    SSS: '\\d{3}',
    A: '(?:AM|PM|am|pm|오전|오후)',
    a: '(?:AM|PM|am|pm|오전|오후)',
    ZZ: '[+-]\\d{2}:?\\d{2}',
    Z: '[+-]\\d{2}:?\\d{2}',
};

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let cachedStampFmt = null;
let cachedStampRe = null;

function buildStampRegex(fmt) {
    const trimmed = String(fmt || '').trim();
    if (!trimmed) return null;
    if (trimmed === cachedStampFmt) return cachedStampRe;

    const wrapped = trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length > 2;
    const inner = wrapped ? trimmed.slice(1, -1) : trimmed;

    let hasToken = false;
    const body = inner.replace(STAMP_TOKEN_RE, (tok) => {
        if (tok.length > 2 && tok.startsWith('[') && tok.endsWith(']')) return escapeRegex(tok.slice(1, -1));
        if (STAMP_TOKEN_MAP[tok]) {
            hasToken = true;
            return STAMP_TOKEN_MAP[tok];
        }
        if (/^\s+$/.test(tok)) return '[ \\t]+';
        return escapeRegex(tok);
    });

    cachedStampFmt = trimmed;
    if (!hasToken) {
        cachedStampRe = null;
        return null;
    }

    const core = wrapped ? `\\[${body}\\]` : `(?:\\[${body}\\]|${body})`;
    // 단독 줄이면 줄바꿈까지 제거, 문장 앞/중간이면 뒤따르는 공백까지 깔끔히 제거
    cachedStampRe = new RegExp(`(?:^[ \\t]*${core}[ \\t]*(?:\\r?\\n|$)|${core}[ \\t]*)`, 'gm');
    return cachedStampRe;
}

function stripEchoedStamp(text, fmt) {
    const re = buildStampRegex(fmt);
    if (!re) return text;
    return text.replace(re, '').replace(/^\s*\r?\n/, '');
}

function onMessageReceived(messageId) {
    const s = getSettings();
    if (!isTargetEnabled() || !s.stamp || !s.stripEchoedStamp) return;

    const c = ctx();
    const msg = c.chat?.[messageId];
    if (!msg || msg.is_user || isExcluded(msg, s) || typeof msg.mes !== 'string') return;

    const cleaned = stripEchoedStamp(msg.mes, s.stampFormat);
    if (cleaned === msg.mes) return;

    msg.mes = cleaned;
    if (Array.isArray(msg.swipes) && typeof msg.swipe_id === 'number') {
        msg.swipes[msg.swipe_id] = cleaned;
    }
    if (typeof c.updateMessageBlock === 'function' && document.querySelector(`.mes[mesid="${messageId}"]`)) {
        c.updateMessageBlock(messageId, msg);
    }
    c.saveChat?.();
}

// 템플릿이 {{now}} 를 쓸 때만 계산한다 (UI 변수 목록엔 없는 숨은 변수라 기존 사용자 호환용)
function nowVars(tpl, tz) {
    return tpl.includes('{{now}}')
        ? { now: toZonedMoment(getMoment()(), tz).format('YYYY-MM-DD dddd HH:mm') }
        : {};
}

// 알림이 필요 없으면 '' 반환 (뒤에서 유효한 메시지 2개만 찾고 중단 → 보통 O(1))
function buildGapNote(chat, s, tz = '') {
    let last = null;
    let prev = null;
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (isExcluded(m, s)) continue;
        if (!last) last = m;
        else {
            prev = m;
            break;
        }
    }
    if (!last) return '';

    if (last.is_user) {
        // 유저가 늦게 답장: 캐릭터 마지막 메시지 -> 유저 메시지
        if (!prev || prev.is_user) return '';
        const from = getTime(prev);
        const to = getTime(last);
        if (!from || !to) return '';

        const gap = to.diff(from, 'seconds');
        if (gap < s.minGapSec) return '';
        return fillTemplate(s.tplUserDelay, {
            ...nowVars(s.tplUserDelay, tz),
            gap: formatGap(gap),
            char: prev.name,
        });
    }

    // 유저 답장 없이 캐릭터가 이어서 보내는 경우: 캐릭터 마지막 메시지 -> 지금
    const from = getTime(last);
    if (!from) return '';

    const gap = getMoment()().diff(from, 'seconds');
    if (gap < s.minGapSec) return '';
    return fillTemplate(s.tplSelfContinuous, {
        ...nowVars(s.tplSelfContinuous, tz),
        gap: formatGap(gap),
        char: last.name,
    });
}

async function onGenerate(chat, _contextSize, _abort, type) {
    // 확장 쪽 오류가 생성 자체를 막으면 안 되므로 전체를 감싼다
    try {
        const s = getSettings();
        setNote('');     // 이전 알림이 남아있지 않게 항상 먼저 비운다
        setRealtime(''); // 리얼타임 프롬프트도 먼저 비운다

        if (type === 'quiet' || type === 'impersonate') return;
        if (!chat?.length || !isTargetEnabled()) return;

        const tz = getTargetTimezone();
        if (s.realtime && s.realtimeTpl?.trim()) setRealtime(s.realtimeTpl, s, tz);
        if (s.stamp) addStamps(chat, s, tz);
        // Continue 는 같은 메시지를 이어 쓰는 것이라 "답장이 없었다" 알림이 의미 없음
        if (s.gapNotice && type !== 'continue') setNote(buildGapNote(chat, s, tz), s);
    } catch (err) {
        console.warn('[Toast] prompt injection failed:', err);
    }
}


/* ---------- 5. 설정 UI ---------- */
// 패널 디자인 가이드(ST-extension-panel-design-guide.md) 기준, CSS 접두사는 pbj-
// 스타일은 style.css 에 있음. 아래는 고정 템플릿이고, 값은 bindPanel()에서 .value 로 채운다.

const BOXES_HTML = `
<fieldset class="pbj-box">
    <legend><i class="fa-solid fa-hourglass-half"></i>Message Gap</legend>
    <div class="pbj-item">
        <div class="pbj-opt pbj-tt-opt-row">
            <label class="pbj-opt-main" for="pbj_tt_gap">
                <span class="pbj-opt-title">Inject message time gap notice</span>
            </label>
            <span class="pbj-head-btns">
                <button type="button" class="pbj-reset pbj-tt-edit-btn" id="pbj_tt_gap_edit" title="Edit notice templates" aria-label="Edit notice templates" aria-expanded="false">
                    <i class="fa-solid fa-pencil"></i>
                </button>
                <label class="pbj-switch" for="pbj_tt_gap">
                    <input type="checkbox" id="pbj_tt_gap"><span class="pbj-slider"></span>
                </label>
            </span>
        </div>
        <small class="pbj-desc">Injects a notice into the prompt showing how much time passed when a reply is delayed.</small>
        <div class="pbj-modes" id="pbj_tt_gap_sub">
            <div class="pbj-field pbj-field-row">
                <label class="pbj-field-name" for="pbj_tt_min">Minimum gap</label>
                <span class="pbj-tt-gap-input">
                    <input type="number" id="pbj_tt_min" class="text_pole" min="0" step="any">
                    <select id="pbj_tt_min_unit" class="text_pole" aria-label="Minimum gap unit">
                        <option value="sec">sec</option>
                        <option value="min">min</option>
                        <option value="hour">hour</option>
                        <option value="day">day</option>
                    </select>
                </span>
            </div>
            <small class="pbj-desc">No notice is injected if the gap is shorter than this. (0 = every turn)</small>

            <div class="pbj-tt-pos-group">
                <div role="radiogroup" aria-label="Injection position">
                    <label class="pbj-radio">
                        <input type="radio" name="pbj_tt_gap_pos" value="2">
                        <span>Before Main Prompt / Story String</span>
                    </label>
                    <label class="pbj-radio">
                        <input type="radio" name="pbj_tt_gap_pos" value="0">
                        <span>After Main Prompt / Story String</span>
                    </label>
                    <label class="pbj-radio">
                        <input type="radio" name="pbj_tt_gap_pos" value="1">
                        <span>In-chat @ Depth</span>
                    </label>
                </div>

                <div class="pbj-tt-depth-row" id="pbj_tt_gap_depth_row">
                    <label class="pbj-tt-inline-field" for="pbj_tt_gap_depth">
                        <span>Depth</span>
                        <input type="number" id="pbj_tt_gap_depth" class="text_pole" min="0">
                    </label>
                    <label class="pbj-tt-inline-field" for="pbj_tt_gap_role">
                        <span>as</span>
                        <select id="pbj_tt_gap_role" class="text_pole">
                            <option value="0">System</option>
                            <option value="1">User</option>
                            <option value="2">Assistant</option>
                        </select>
                    </label>
                </div>
            </div>

            <div class="pbj-tt-tpl-editor" id="pbj_tt_gap_editor" hidden>
                <div class="pbj-tt-tpl-group" id="pbj_tt_tpl_user_item">
                    <div class="pbj-head pbj-head-row">
                        <span>When you reply late</span>
                        <span class="pbj-head-btns">
                            <button type="button" class="pbj-reset pbj-tt-edit-btn" id="pbj_tt_tpl_user_info_btn" title="Show info" aria-label="Show info" aria-expanded="false"><i class="fa-solid fa-circle-info"></i></button>
                            <button type="button" class="pbj-reset" id="pbj_tt_tpl_user_reset" title="Reset" aria-label="Reset"><i class="fa-solid fa-rotate-left"></i></button>
                        </span>
                    </div>
                    <small class="pbj-desc" id="pbj_tt_tpl_user_info" hidden>Prompt injected when you reply after the minimum gap has passed.</small>
                    <textarea id="pbj_tt_tpl_user" class="text_pole" rows="3"></textarea>
                </div>
                <div class="pbj-tt-tpl-group" id="pbj_tt_tpl_self_item">
                    <div class="pbj-head pbj-head-row">
                        <span>When you didn't reply</span>
                        <span class="pbj-head-btns">
                            <button type="button" class="pbj-reset pbj-tt-edit-btn" id="pbj_tt_tpl_self_info_btn" title="Show info" aria-label="Show info" aria-expanded="false"><i class="fa-solid fa-circle-info"></i></button>
                            <button type="button" class="pbj-reset" id="pbj_tt_tpl_self_reset" title="Reset" aria-label="Reset"><i class="fa-solid fa-rotate-left"></i></button>
                        </span>
                    </div>
                    <small class="pbj-desc" id="pbj_tt_tpl_self_info" hidden>Prompt injected when the character sends another message in a row without your reply.</small>
                    <textarea id="pbj_tt_tpl_self" class="text_pole" rows="4"></textarea>
                </div>
                <small class="pbj-desc pbj-tt-vars">
                    Available variables:
                    <code>{{gap}}</code> elapsed time ·
                    <code>{{char}}</code> character name ·
                    <code>{{user}}</code> your name
                </small>
            </div>
        </div>
    </div>
</fieldset>

<fieldset class="pbj-box">
    <legend><i class="fa-solid fa-stopwatch"></i>Real-Time</legend>
    <div class="pbj-item">
        <div class="pbj-opt pbj-tt-opt-row">
            <label class="pbj-opt-main" for="pbj_tt_rt">
                <span class="pbj-opt-title">Inject current time prompt</span>
            </label>
            <span class="pbj-head-btns">
                <button type="button" class="pbj-reset pbj-tt-edit-btn" id="pbj_tt_rt_edit" title="Edit prompt" aria-label="Edit prompt" aria-expanded="false">
                    <i class="fa-solid fa-pencil"></i>
                </button>
                <label class="pbj-switch" for="pbj_tt_rt">
                    <input type="checkbox" id="pbj_tt_rt"><span class="pbj-slider"></span>
                </label>
            </span>
        </div>
        <small class="pbj-desc">Injects the current time into the prompt every turn so the AI stays aware of real time.</small>

        <div class="pbj-modes" id="pbj_tt_rt_sub">
            <div role="radiogroup" aria-label="Injection position">
                <label class="pbj-radio">
                    <input type="radio" name="pbj_tt_rt_pos" value="2">
                    <span>Before Main Prompt / Story String</span>
                </label>
                <label class="pbj-radio">
                    <input type="radio" name="pbj_tt_rt_pos" value="0">
                    <span>After Main Prompt / Story String</span>
                </label>
                <label class="pbj-radio">
                    <input type="radio" name="pbj_tt_rt_pos" value="1">
                    <span>In-chat @ Depth</span>
                </label>
            </div>

            <div class="pbj-tt-depth-row" id="pbj_tt_rt_depth_row">
                <label class="pbj-tt-inline-field" for="pbj_tt_rt_depth">
                    <span>Depth</span>
                    <input type="number" id="pbj_tt_rt_depth" class="text_pole" min="0">
                </label>
                <label class="pbj-tt-inline-field" for="pbj_tt_rt_role">
                    <span>as</span>
                    <select id="pbj_tt_rt_role" class="text_pole">
                        <option value="0">System</option>
                        <option value="1">User</option>
                        <option value="2">Assistant</option>
                    </select>
                </label>
            </div>

            <div class="pbj-tt-tpl-editor" id="pbj_tt_rt_editor" hidden>
                <div class="pbj-head pbj-head-row">
                    <span>Prompt to inject</span>
                    <span class="pbj-head-btns">
                        <button type="button" class="pbj-reset" id="pbj_tt_rt_reset" title="Reset" aria-label="Reset">
                            <i class="fa-solid fa-rotate-left"></i>
                        </button>
                    </span>
                </div>
                <textarea id="pbj_tt_rt_tpl" class="text_pole" rows="2"></textarea>
                <small class="pbj-desc pbj-tt-vars">
                    Available variables:
                    <code>{{time}}</code> time ·
                    <code>{{date}}</code> date ·
                    <code>{{weekday}}</code> weekday ·
                    <code>{{isotime}}</code> 24h ·
                    <code>{{isodate}}</code> YYYY-MM-DD ·
                    <code>{{timezone}}</code> timezone ·
                    <code>{{datetimeformat YYYY-MM-DD HH:mm}}</code> custom format
                </small>
            </div>
        </div>
    </div>
    <div class="pbj-item" id="pbj_tt_tz_item">
        <div class="pbj-opt pbj-tt-opt-row">
            <label class="pbj-opt-main" for="pbj_tt_tz_on">
                <span class="pbj-opt-title">Use a separate timezone for this character</span>
            </label>
            <span class="pbj-head-btns">
                <button type="button" class="pbj-reset pbj-tt-edit-btn" id="pbj_tt_tz_info_btn" title="Show info" aria-label="Show info" aria-expanded="false">
                    <i class="fa-solid fa-circle-info"></i>
                </button>
                <label class="pbj-switch" for="pbj_tt_tz_on">
                    <input type="checkbox" id="pbj_tt_tz_on"><span class="pbj-slider"></span>
                </label>
            </span>
        </div>
        <small class="pbj-desc" id="pbj_tt_tz_info" hidden>When enabled, the selected timezone applies to this character only. DST is handled automatically, and timestamps and Message Gap times adjust to match.</small>
        <div class="pbj-modes" id="pbj_tt_tz_sub">
            <label class="pbj-field" for="pbj_tt_tz">
                <span class="pbj-field-name">Timezone</span>
                <select id="pbj_tt_tz" class="text_pole"></select>
            </label>
            <small class="pbj-desc" id="pbj_tt_tz_preview"></small>
        </div>
    </div>
</fieldset>

<fieldset class="pbj-box">
    <legend><i class="fa-solid fa-clock"></i>Prompt Timestamps</legend>
    <div class="pbj-item">
        <label class="pbj-opt" for="pbj_tt_stamp">
            <span class="pbj-opt-title">Add timestamps to messages</span>
            <span class="pbj-switch"><input type="checkbox" id="pbj_tt_stamp"><span class="pbj-slider"></span></span>
        </label>
        <small class="pbj-desc">Prepends the date & time to each message sent to the AI. (Alters outgoing prompt only)</small>
        <div class="pbj-modes" id="pbj_tt_stamp_sub">
            <div class="pbj-field">
                <div class="pbj-tt-field-head">
                    <label class="pbj-field-name" for="pbj_tt_fmt">Date & time format</label>
                    <button type="button" class="pbj-reset pbj-tt-edit-btn" id="pbj_tt_fmt_info_btn" title="Show info" aria-label="Show info" aria-expanded="false">
                        <i class="fa-solid fa-circle-info"></i>
                    </button>
                </div>
                <input type="text" id="pbj_tt_fmt" class="text_pole">
            </div>
            <small class="pbj-desc" id="pbj_tt_fmt_info" hidden>Format added before each message. Default looks like <code>2026-11-28 Sat 14:30</code>. (YYYY=year, MM=month, DD=day, ddd=weekday, HH=hour, mm=min)</small>
            <label class="pbj-field pbj-field-row" for="pbj_tt_n">
                <span class="pbj-field-name">Recent messages to stamp</span>
                <input type="number" id="pbj_tt_n" class="text_pole" min="0">
            </label>
            <small class="pbj-desc">0 = apply to all messages.</small>
            <label class="pbj-opt pbj-tt-sub-opt" for="pbj_tt_strip_stamp">
                <span class="pbj-opt-title">Auto-remove date & time from AI replies</span>
                <span class="pbj-switch"><input type="checkbox" id="pbj_tt_strip_stamp"><span class="pbj-slider"></span></span>
            </label>
            <small class="pbj-desc">Automatically strips matching date & time strings if the AI echoes them in new replies.</small>
        </div>
    </div>
</fieldset>

<fieldset class="pbj-box pbj-collapsible pbj-collapsed">
    <legend class="pbj-toggle" tabindex="0" role="button" aria-expanded="false">
        <i class="fa-solid fa-sliders"></i>Other Settings<i class="fa-solid fa-chevron-right pbj-chevron"></i>
    </legend>
    <div class="pbj-item">
        <label class="pbj-opt" for="pbj_tt_default_on">
            <span class="pbj-opt-title">Default on for characters</span>
            <span class="pbj-switch"><input type="checkbox" id="pbj_tt_default_on"><span class="pbj-slider"></span></span>
        </label>
        <small class="pbj-desc">Applies Toast automatically to characters you haven't toggled individually.</small>
    </div>
    <div class="pbj-item">
        <label class="pbj-opt" for="pbj_tt_default_group_on">
            <span class="pbj-opt-title">Default on for groups</span>
            <span class="pbj-switch"><input type="checkbox" id="pbj_tt_default_group_on"><span class="pbj-slider"></span></span>
        </label>
        <small class="pbj-desc">Applies Toast automatically to groups you haven't toggled individually.</small>
    </div>
    <div class="pbj-item">
        <label class="pbj-opt" for="pbj_tt_ignore_slash">
            <span class="pbj-opt-title">Ignore slash command messages</span>
            <span class="pbj-switch"><input type="checkbox" id="pbj_tt_ignore_slash"><span class="pbj-slider"></span></span>
        </label>
        <small class="pbj-desc">Excludes messages created by slash commands (e.g. /sendas, /comment, /sys) from Message Gap, timestamps, and auto-removal.</small>
    </div>
    <small class="pbj-desc pbj-hint">Click to expand: default activation and slash command handling.</small>
</fieldset>`;

// 상위 토글이 꺼지면 하위 칸을 흐리게 + input 도 같이 잠근다 (키보드 조작 방지)
function setDisabled(box, off) {
    box.classList.toggle('pbj-disabled', off);
    for (const f of box.querySelectorAll('input, textarea, select, button')) f.disabled = off;
}

function bindPanel(wrap) {
    const byId = (id) => wrap.querySelector(`#${id}`);
    // 값은 즉시 메모리에 반영하고, 입력 중 연타(textarea/숫자칸)는 저장만 늦춘다
    let saveTimer = null;
    const flushSave = () => {
        if (saveTimer === null) return;
        clearTimeout(saveTimer);
        saveTimer = null;
        saveSettings();
    };
    const saveLater = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(flushSave, 400);
    };
    window.addEventListener('pagehide', flushSave);
    const store = (key, value, deferred = false) => {
        getSettings()[key] = value;
        if (deferred) saveLater();
        else saveSettings();
    };

    // 켜짐/꺼짐이 바뀌면 의존하는 칸들의 잠금 상태를 다시 맞춘다
    const sync = () => {
        const s = getSettings();

        // 1. Message Gap
        byId('pbj_tt_gap_edit').disabled = !s.gapNotice;
        setDisabled(byId('pbj_tt_gap_sub'), !s.gapNotice);
        if (s.gapNotice) {
            setDisabled(byId('pbj_tt_gap_depth_row'), Number(s.gapPos) !== IN_CHAT);
        }

        // 2. Real-Time
        byId('pbj_tt_rt_edit').disabled = !s.realtime;
        setDisabled(byId('pbj_tt_rt_sub'), !s.realtime);
        if (s.realtime) {
            setDisabled(byId('pbj_tt_rt_depth_row'), Number(s.realtimePos) !== IN_CHAT);
        }

        // 3. Prompt Timestamps
        setDisabled(byId('pbj_tt_stamp_sub'), !s.stamp);
    };

    const bindCheck = (id, key) => {
        const input = byId(id);
        input.checked = !!getSettings()[key];
        input.addEventListener('change', () => {
            store(key, input.checked);
            sync();
        });
    };

    const bindValue = (id, key, isNumber = false) => {
        const input = byId(id);
        input.value = getSettings()[key];
        input.addEventListener('input', () => {
            // 숫자는 음수/소수/빈칸을 0 이상의 정수로 정리 (빈칸은 0, 즉 '전부' 로 해석되니 stampLastN 은 주의)
            store(key, isNumber ? Math.max(0, Math.floor(Number(input.value)) || 0) : input.value, true);
        });
    };

    // 초기화 버튼: 기본값으로 되돌림
    const bindReset = (buttonId, inputId, key) => {
        byId(buttonId).addEventListener('click', () => {
            byId(inputId).value = DEFAULTS[key];
            store(key, DEFAULTS[key]);
        });
    };

    // 주입 위치 라디오 + Role 셀렉트 공용 바인딩 (Message Gap / Real-Time)
    const bindPosRole = (radioName, posKey, roleId, roleKey) => {
        for (const radio of wrap.querySelectorAll(`input[name="${radioName}"]`)) {
            radio.checked = Number(radio.value) === Number(getSettings()[posKey]);
            radio.addEventListener('change', () => {
                if (!radio.checked) return;
                store(posKey, Number(radio.value));
                sync();
            });
        }
        const roleSelect = byId(roleId);
        roleSelect.value = String(getSettings()[roleKey]);
        roleSelect.addEventListener('change', () => {
            store(roleKey, Number(roleSelect.value));
        });
    };

    // 연필 / 정보(ⓘ) 버튼: 편집창 및 부연설명 토글
    const bindEditorToggle = (btnId, editorId, focusId) => {
        const btn = byId(btnId);
        const editor = byId(editorId);
        btn.addEventListener('click', () => {
            const open = editor.hidden;
            editor.hidden = !open;
            btn.setAttribute('aria-expanded', String(open));
            btn.classList.toggle('pbj-tt-edit-active', open);
            if (open && focusId) byId(focusId).focus();
        });
    };

    /* --- 1. Message Gap --- */
    bindCheck('pbj_tt_gap', 'gapNotice');
    bindEditorToggle('pbj_tt_gap_edit', 'pbj_tt_gap_editor', 'pbj_tt_tpl_user');

    // 최소 간격: 숫자 + 단위(sec/min/hour/day)를 minGapSec(초)로 환산 저장
    const GAP_UNIT_MULT = { sec: 1, min: 60, hour: 3600, day: 86400 };
    const minInput = byId('pbj_tt_min');
    const minUnit = byId('pbj_tt_min_unit');
    const initUnit = GAP_UNIT_MULT[getSettings().minGapUnit] ? getSettings().minGapUnit : 'sec';
    minUnit.value = initUnit;
    minInput.value = Number((getSettings().minGapSec / GAP_UNIT_MULT[initUnit]).toFixed(2));

    const saveMinGap = () => {
        const mult = GAP_UNIT_MULT[minUnit.value] || 1;
        const val = Math.max(0, Number(minInput.value) || 0);
        const s = getSettings();
        s.minGapUnit = minUnit.value;
        s.minGapSec = Math.round(val * mult);
        saveLater();
    };
    minInput.addEventListener('input', saveMinGap);
    minUnit.addEventListener('change', saveMinGap);

    bindPosRole('pbj_tt_gap_pos', 'gapPos', 'pbj_tt_gap_role', 'gapRole');
    bindValue('pbj_tt_gap_depth', 'gapDepth', true);
    bindValue('pbj_tt_tpl_user', 'tplUserDelay');
    bindValue('pbj_tt_tpl_self', 'tplSelfContinuous');
    bindReset('pbj_tt_tpl_user_reset', 'pbj_tt_tpl_user', 'tplUserDelay');
    bindReset('pbj_tt_tpl_self_reset', 'pbj_tt_tpl_self', 'tplSelfContinuous');
    bindEditorToggle('pbj_tt_tpl_user_info_btn', 'pbj_tt_tpl_user_info');
    bindEditorToggle('pbj_tt_tpl_self_info_btn', 'pbj_tt_tpl_self_info');

    /* --- 2. Real-Time --- */
    bindCheck('pbj_tt_rt', 'realtime');
    bindEditorToggle('pbj_tt_rt_edit', 'pbj_tt_rt_editor', 'pbj_tt_rt_tpl');
    bindPosRole('pbj_tt_rt_pos', 'realtimePos', 'pbj_tt_rt_role', 'realtimeRole');
    bindValue('pbj_tt_rt_depth', 'realtimeDepth', true);
    bindValue('pbj_tt_rt_tpl', 'realtimeTpl');
    bindReset('pbj_tt_rt_reset', 'pbj_tt_rt_tpl', 'realtimeTpl');

    // 타임존 셀렉트 채우기 (주요 시간대만)
    bindEditorToggle('pbj_tt_tz_info_btn', 'pbj_tt_tz_info');
    const tzOn = byId('pbj_tt_tz_on');
    const tzSub = byId('pbj_tt_tz_sub');
    const tzSelect = byId('pbj_tt_tz');
    const tzPreview = byId('pbj_tt_tz_preview');
    const fillTimezones = () => {
        const frag = document.createDocumentFragment();
        for (const [tz, label] of COMMON_TIMEZONES) {
            const opt = document.createElement('option');
            opt.value = tz;
            opt.textContent = label;
            frag.append(opt);
        }
        tzSelect.replaceChildren(frag);
    };
    fillTimezones();

    const refreshTzUI = (target = getTarget()) => {
        const cfg = getTargetTzConfig(target);
        const tz = cfg.tz || COMMON_TIMEZONES[0][0];
        if (!Array.from(tzSelect.options).some((o) => o.value === tz)) {
            const extra = document.createElement('option');
            extra.value = tz;
            extra.textContent = tz;
            tzSelect.append(extra);
        }
        tzOn.disabled = !target;
        tzOn.checked = !!target && cfg.enabled;
        tzSelect.value = tz;
        setDisabled(tzSub, !target || !cfg.enabled);
        tzPreview.textContent = formatTzPreview(cfg.enabled ? tz : '');
    };

    tzOn.addEventListener('change', () => {
        const target = getTarget();
        if (!target) return;
        setTargetTzConfig(target, { enabled: tzOn.checked, tz: tzSelect.value });
        refreshTzUI(target);
    });

    tzSelect.addEventListener('change', () => {
        const target = getTarget();
        if (!target) return;
        setTargetTzConfig(target, { tz: tzSelect.value });
        refreshTzUI(target);
    });

    /* --- 3. Prompt Timestamps --- */
    bindCheck('pbj_tt_stamp', 'stamp');
    bindValue('pbj_tt_fmt', 'stampFormat');
    bindEditorToggle('pbj_tt_fmt_info_btn', 'pbj_tt_fmt_info');
    bindValue('pbj_tt_n', 'stampLastN', true);
    bindCheck('pbj_tt_strip_stamp', 'stripEchoedStamp');

    /* --- 4. Other Settings --- */
    for (const [id, key] of [
        ['pbj_tt_default_on', 'defaultEnabled'],
        ['pbj_tt_default_group_on', 'defaultEnabledGroup'],
    ]) {
        const el = byId(id);
        el.checked = !!getSettings()[key];
        el.addEventListener('change', () => {
            store(key, el.checked);
            refreshTarget();
        });
    }
    bindCheck('pbj_tt_ignore_slash', 'ignoreSlashCommands');

    // 접이식 박스 (제목/안내문구 클릭 + Enter/Space)
    for (const box of wrap.querySelectorAll('.pbj-collapsible')) {
        const head = box.querySelector('.pbj-toggle');
        const toggle = () => {
            const collapsed = box.classList.toggle('pbj-collapsed');
            head.setAttribute('aria-expanded', String(!collapsed));
        };
        head.addEventListener('click', toggle);
        head.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            toggle();
        });
        box.querySelector('.pbj-hint')?.addEventListener('click', toggle);
    }

    /* --- 상단 카드 머리(plate.js) 연결 --- */
    const card = document.querySelector(`.pbj-mod[data-pbj-card="${KEY}"]`);
    const tab = document.querySelector(`.pbj-tab[data-pbj-tab="${KEY}"]`);
    const headTitle = card?.querySelector('.pbj-mod-head .pbj-head');
    const headDesc = card?.querySelector('.pbj-mod-head .pbj-desc');
    const headSwitch = card?.querySelector(`input[data-pbj-target="${KEY}"]`);
    const body = card?.querySelector('.pbj-mod-body');

    const refreshTarget = () => {
        const target = getTarget();
        refreshTzUI(target);

        if (!card || !headSwitch) return;
        const on = isTargetEnabled(target);

        headSwitch.disabled = !target;
        headSwitch.checked = on;
        card.classList.toggle('pbj-off', !on);
        if (body) body.inert = !on;
        tab?.classList.toggle('pbj-tab-off', !on);

        if (headTitle) {
            headTitle.textContent = target ? `Toast :: ${target.name}` : 'Toast :: Tikitaka';
        }
        if (headDesc) {
            headDesc.textContent = target
                ? `Settings for real-time tikitaka (applies to this ${target.isGroup ? 'group' : 'character'} only)`
                : 'No character selected · Open a chat to toggle';
        }
    };

    headSwitch?.addEventListener('change', () => {
        const target = getTarget();
        if (!target) return;
        setTargetEnabled(target, headSwitch.checked);
        refreshTarget();
    });

    const c = ctx();
    const chatChanged = c.event_types?.CHAT_CHANGED ?? c.eventTypes?.CHAT_CHANGED ?? 'chat_id_changed';
    const appReady = c.event_types?.APP_READY ?? c.eventTypes?.APP_READY ?? 'app_ready';
    c.eventSource?.on(chatChanged, refreshTarget);
    c.eventSource?.on(appReady, refreshTarget);
    tab?.addEventListener('click', refreshTarget);

    refreshTarget();
    sync();
}

function buildPanel() {
    const wrap = document.createElement('div');
    wrap.id = `pbj-${KEY}-settings`;
    wrap.className = 'pbj-settings';

    const slot = document.getElementById(`pbj-panel-${KEY}`);
    if (slot) {
        // plate.js가 만든 패널 안에는 박스만 넣는다 (바깥 드로어는 plate.js 담당)
        wrap.innerHTML = BOXES_HTML;
        slot.replaceChildren(wrap);
    } else {
        // 패널이 없으면 확장 설정창에 자기 드로어를 직접 붙인다
        const host =
            document.getElementById('extensions_settings2') ||
            document.getElementById('extensions_settings');
        if (!host || document.getElementById(wrap.id)) return;
        wrap.innerHTML = `
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>토스트</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">${BOXES_HTML}</div>
            </div>`;
        host.append(wrap);
    }

    bindPanel(wrap);
}


/* ---------- 시작 ---------- */

let initialized = false;

export function init() {
    if (initialized) return;
    initialized = true;

    migrateOldSettings();
    buildPanel();
    registerInterceptor(onGenerate); // 캐릭터별 토글을 새로고침 없이 즉시 반영하려면 인터셉터는 항상 등록
    const c = ctx();
    const msgReceived = c.event_types?.MESSAGE_RECEIVED ?? c.eventTypes?.MESSAGE_RECEIVED ?? 'message_received';
    c.eventSource?.on(msgReceived, onMessageReceived);
}
