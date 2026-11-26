// toast.js - 토스트 (구 티키타카)
// 프롬프트가 만들어지기 직전에
//   1) 각 메시지 앞에 시간 스탬프를 붙이고 (프롬프트 사본에만 적용)
//   2) 답장 간격이 길면 "이만큼 지났다"는 알림을 시스템 메시지로 끼워 넣는다.
// 설정: getAllSettings().toast
// 의존: settings.js, butterknife.js

import { getAllSettings, saveSettings } from './settings.js';
import { registerInterceptor } from './butterknife.js';

const KEY = 'toast';
const PROMPT_SLOT = 'msg_gap_awareness'; // 예전 단독 확장과 같은 슬롯 이름 유지

// setExtensionPrompt에 넘길 값들 (숫자만 있으면 나중에 못 알아봄)
const IN_CHAT = 1;
const ROLE_SYSTEM = 0;

const DEFAULTS = {
    enabled: true,
    gapNotice: true,
    minGapSec: 60,
    stamp: true,
    stampFormat: 'YYYY-MM-DD ddd HH:mm',
    stampLastN: 0, // 0 = 전부
    tplUserDelay:
        "[Notice: {{user}} replied {{gap}} after {{char}}'s last message. Current time: {{now}}]",
    tplSelfContinuous:
        "[Notice: {{user}} has NOT replied to {{char}}'s last message. {{gap}} have passed since then. " +
        "The next message is a consecutive message from {{char}} alone, following {{char}}'s previous message. " +
        'Current time: {{now}}]',
};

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
        if (s[k] === undefined) s[k] = v;
    }
    return s;
}

// 예전 확장 설정은 티키타카 설정이 아직 없을 때 딱 한 번만 가져온다
function migrateOldSettings() {
    const pantry = getAllSettings();
    if (pantry[KEY]) return;
    const old = ctx().extensionSettings?.[PROMPT_SLOT];
    if (!old) return;
    pantry[KEY] = { ...old };
    saveSettings();
}


/* ---------- 2. 메시지 시간 읽기 ---------- */

// 숨김(/hide), 시스템, comment, 슬래시 명령어로 만든 메시지는 대화로 안 친다
const isExcluded = (m) =>
    !m || m.is_system || m.extra?.type === 'comment' || m.extra?.model === 'slash command';

// send_date 포맷이 버전마다 달라서 되는 걸 찾을 때까지 차례로 시도
function getTime(msg) {
    const raw = msg?.send_date;
    if (!raw) return null;
    const moment = getMoment();

    const attempts = [
        () => moment(raw),
        () => moment(new Date(raw)),
        () => {
            // 구버전: "2024-1-1 @12h 30m 15s 123ms"
            const m = String(raw).match(/(\d{4})-(\d+)-(\d+) @(\d+)h (\d+)m (\d+)s/);
            return m && moment([+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]]);
        },
        () => moment(raw, 'LL LT'), // "January 1, 2024 12:30pm"
    ];

    for (const attempt of attempts) {
        const t = attempt();
        if (t?.isValid()) return t;
    }
    return null;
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
    return ctx().substituteParams ? ctx().substituteParams(out) : out;
}


/* ---------- 4. 인터셉터 ---------- */

function setNote(text) {
    ctx().setExtensionPrompt(PROMPT_SLOT, text, IN_CHAT, 0, false, ROLE_SYSTEM);
}

// 각 메시지 앞에 [시간] 붙이기. chat은 프롬프트용 사본이라 원본 채팅은 안 바뀐다.
function addStamps(chat, s) {
    const start = s.stampLastN > 0 ? Math.max(0, chat.length - s.stampLastN) : 0;
    for (const msg of chat.slice(start)) {
        if (isExcluded(msg) || typeof msg.mes !== 'string') continue;
        const t = getTime(msg);
        if (t) msg.mes = `[${t.format(s.stampFormat)}]\n${msg.mes}`;
    }
}

// 알림이 필요 없으면 '' 반환
function buildGapNote(chat, s) {
    const real = chat.filter((m) => !isExcluded(m));
    const last = real.at(-1);
    const prev = real.at(-2);
    if (!last) return '';

    const now = getMoment()();
    const vars = { now: now.format('YYYY-MM-DD dddd HH:mm') };

    if (last.is_user) {
        // 유저가 늦게 답장: 캐릭터 마지막 메시지 -> 유저 메시지
        if (!prev || prev.is_user) return '';
        const from = getTime(prev);
        const to = getTime(last);
        if (!from || !to) return '';

        const gap = to.diff(from, 'seconds');
        if (gap < s.minGapSec) return '';
        return fillTemplate(s.tplUserDelay, { ...vars, gap: formatGap(gap), char: prev.name });
    }

    // 유저 답장 없이 캐릭터가 이어서 보내는 경우: 캐릭터 마지막 메시지 -> 지금
    const from = getTime(last);
    if (!from) return '';

    const gap = now.diff(from, 'seconds');
    if (gap < s.minGapSec) return '';
    return fillTemplate(s.tplSelfContinuous, { ...vars, gap: formatGap(gap), char: last.name });
}

async function onGenerate(chat, _contextSize, _abort, type) {
    const s = getSettings();
    setNote(''); // 이전 알림이 남아있지 않게 항상 먼저 비운다

    if (!s.enabled || !chat?.length) return;
    if (type === 'quiet' || type === 'impersonate') return;

    if (s.stamp) addStamps(chat, s);
    if (s.gapNotice) setNote(buildGapNote(chat, s));
}


/* ---------- 5. 설정 UI ---------- */
// 패널 디자인 가이드(ST-extension-panel-design-guide.md) 기준, CSS 접두사는 pbj-
// 스타일은 style.css 에 있음. 아래는 고정 템플릿이고, 값은 bindPanel()에서 .value 로 채운다.

const BOXES_HTML = `
<fieldset class="pbj-box">
    <legend><i class="fa-solid fa-hourglass-half"></i>간격 알림</legend>
    <div class="pbj-item">
        <label class="pbj-opt" for="pbj_tt_gap">
            <span class="pbj-opt-title">메시지 간격 알림 주입</span>
            <span class="pbj-switch"><input type="checkbox" id="pbj_tt_gap"><span class="pbj-slider"></span></span>
        </label>
        <small class="pbj-desc">답장이 늦어지면 "얼마나 지났는지"를 알림으로 프롬프트에 넣어요.</small>
        <div class="pbj-modes" id="pbj_tt_gap_sub">
            <label class="pbj-field pbj-field-row" for="pbj_tt_min">
                <span class="pbj-field-name">최소 간격 (초)</span>
                <input type="number" id="pbj_tt_min" class="text_pole" min="0">
            </label>
            <small class="pbj-desc">이 시간보다 짧으면 알림을 넣지 않아요.</small>
        </div>
    </div>
</fieldset>

<fieldset class="pbj-box">
    <legend><i class="fa-solid fa-clock"></i>시간 표시</legend>
    <div class="pbj-item">
        <label class="pbj-opt" for="pbj_tt_stamp">
            <span class="pbj-opt-title">각 메시지에 시간 표시</span>
            <span class="pbj-switch"><input type="checkbox" id="pbj_tt_stamp"><span class="pbj-slider"></span></span>
        </label>
        <small class="pbj-desc">각 메시지 앞에 [날짜 시간]을 붙여 AI에게 보내요. 채팅창과 저장된 메시지는 그대로예요.</small>
        <div class="pbj-modes" id="pbj_tt_stamp_sub">
            <label class="pbj-field" for="pbj_tt_fmt">
                <span class="pbj-field-name">시간 형식</span>
                <input type="text" id="pbj_tt_fmt" class="text_pole">
            </label>
            <small class="pbj-desc">moment.js 형식이에요. 예: YYYY-MM-DD ddd HH:mm</small>
            <label class="pbj-field pbj-field-row" for="pbj_tt_n">
                <span class="pbj-field-name">표시할 최근 메시지 수</span>
                <input type="number" id="pbj_tt_n" class="text_pole" min="0">
            </label>
            <small class="pbj-desc">0이면 전부 표시해요.</small>
        </div>
    </div>
</fieldset>

<fieldset class="pbj-box pbj-collapsible pbj-collapsed">
    <legend class="pbj-toggle" tabindex="0" role="button" aria-expanded="false">
        <i class="fa-solid fa-pen-to-square"></i>알림 문구<i class="fa-solid fa-chevron-right pbj-chevron"></i>
    </legend>
    <small class="pbj-desc pbj-intro">사용 가능한 변수: {{gap}} {{now}} {{char}} {{user}}</small>
    <div class="pbj-item" id="pbj_tt_tpl_user_item">
        <div class="pbj-head pbj-head-row">
            <span>내가 늦게 답장했을 때</span>
            <span class="pbj-head-btns">
                <button type="button" class="pbj-reset" id="pbj_tt_tpl_user_reset" title="Reset" aria-label="Reset"><i class="fa-solid fa-rotate-left"></i></button>
            </span>
        </div>
        <textarea id="pbj_tt_tpl_user" class="text_pole" rows="3"></textarea>
    </div>
    <div class="pbj-item" id="pbj_tt_tpl_self_item">
        <div class="pbj-head pbj-head-row">
            <span>캐릭터가 연속으로 보낼 때</span>
            <span class="pbj-head-btns">
                <button type="button" class="pbj-reset" id="pbj_tt_tpl_self_reset" title="Reset" aria-label="Reset"><i class="fa-solid fa-rotate-left"></i></button>
            </span>
        </div>
        <textarea id="pbj_tt_tpl_self" class="text_pole" rows="4"></textarea>
    </div>
    <small class="pbj-desc pbj-hint">Click to expand: 알림 문구 템플릿 2개 (늦은 답장 · 연속 메시지).</small>
</fieldset>`;

// 상위 토글이 꺼지면 하위 칸을 흐리게 + input 도 같이 잠근다 (키보드 조작 방지)
function setDisabled(box, off) {
    box.classList.toggle('pbj-disabled', off);
    for (const f of box.querySelectorAll('input, textarea, button')) f.disabled = off;
}

function bindPanel(wrap) {
    const byId = (id) => wrap.querySelector(`#${id}`);
    const store = (key, value) => {
        getSettings()[key] = value;
        saveSettings();
    };

    // 켜짐/꺼짐이 바뀌면 의존하는 칸들의 잠금 상태를 다시 맞춘다
    const sync = () => {
        const s = getSettings();
        setDisabled(byId('pbj_tt_gap_sub'), !s.gapNotice);
        setDisabled(byId('pbj_tt_stamp_sub'), !s.stamp);
        for (const id of ['pbj_tt_tpl_user_item', 'pbj_tt_tpl_self_item']) {
            setDisabled(byId(id), !s.gapNotice);
        }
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
            store(key, isNumber ? Number(input.value) || 0 : input.value);
        });
    };

    // 초기화 버튼: 기본값으로 되돌림
    const bindReset = (buttonId, inputId, key) => {
        byId(buttonId).addEventListener('click', () => {
            byId(inputId).value = DEFAULTS[key];
            store(key, DEFAULTS[key]);
        });
    };

    bindCheck('pbj_tt_gap', 'gapNotice');
    bindCheck('pbj_tt_stamp', 'stamp');
    bindValue('pbj_tt_min', 'minGapSec', true);
    bindValue('pbj_tt_fmt', 'stampFormat');
    bindValue('pbj_tt_n', 'stampLastN', true);
    bindValue('pbj_tt_tpl_user', 'tplUserDelay');
    bindValue('pbj_tt_tpl_self', 'tplSelfContinuous');
    bindReset('pbj_tt_tpl_user_reset', 'pbj_tt_tpl_user', 'tplUserDelay');
    bindReset('pbj_tt_tpl_self_reset', 'pbj_tt_tpl_self', 'tplSelfContinuous');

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

export function init() {
    migrateOldSettings();
    buildPanel(); // 설정 UI 는 꺼져 있어도 그린다 (꺼진 상태의 흐림/클릭 막기는 plate.js 가 담당)
    if (!getSettings().enabled) return; // 기능(인터셉터)은 켜져 있을 때만 등록
    registerInterceptor(onGenerate);
}
