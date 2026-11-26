// settings.js - 설정 저장/불러오기
import { extension_settings } from '../../../../extensions.js';
import { saveSettingsDebounced } from '../../../../../script.js';

export const EXT = 'pbj-sandwich';
const SCHEMA_VERSION = 2;

const DEFAULTS = {
    peanut: { enabled: true },
    butter: { enabled: true },
    jelly:  { enabled: false }, // 비어 있음
    toast:  { enabled: true },
    crust:  { enabled: false }, // 비어 있음
    spread: { enabled: true },  // 보조 모듈 (탭/스위치 없음)
};

// 모듈 이름이 바뀌기 전(v1) 저장값을 새 이름으로 옮긴다.
//   jelly(alter)   -> peanut
//   toast(프리필)  -> butter
//   tikitaka       -> toast
// 순서가 중요함: 옛 toast를 butter로 먼저 치워야 tikitaka가 toast 자리로 들어갈 수 있다.
function migrateRenamedKeys(root) {
    if ((root._v ?? 1) >= SCHEMA_VERSION) return false;
    const rename = (from, to) => {
        if (root[from] === undefined) return;
        if (root[to] === undefined) root[to] = root[from];
        delete root[from];
    };
    rename('jelly', 'peanut');
    rename('toast', 'butter');
    rename('tikitaka', 'toast');
    root._v = SCHEMA_VERSION;
    return true;
}

export function loadSettings() {
    extension_settings[EXT] = extension_settings[EXT] || {};
    const root = extension_settings[EXT];
    const migrated = migrateRenamedKeys(root);
    for (const [k, v] of Object.entries(DEFAULTS)) {
        root[k] = { ...v, ...root[k] };
    }
    if (migrated) saveSettings();
}

export function getAllSettings() {
    return extension_settings[EXT];
}

export function saveSettings() {
    saveSettingsDebounced();
}
