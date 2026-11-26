// jelly.js - Jelly
// 하는 일: 비워둠 (미정)
// 설정 키: getAllSettings().jelly
// 의존: settings.js, butterknife.js
import { getAllSettings } from './settings.js';
import { registerInterceptor } from './butterknife.js';

const KEY = 'jelly';

export function init() {
    const s = getAllSettings()[KEY];
    if (!s.enabled) return;

    // TODO: 여기에 Jelly 기능 구현
    // 프롬프트 생성 직전에 개입해야 하면:
    // registerInterceptor(async (chat, contextSize, abort, type) => { ... });
}
