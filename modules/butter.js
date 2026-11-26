// butter.js - Butter
// 하는 일: 프리필 관리
// 설정 키: getAllSettings().butter
// 의존: settings.js, butterknife.js
import { getAllSettings } from './settings.js';
import { registerInterceptor } from './butterknife.js';

const KEY = 'butter';

export function init() {
    const s = getAllSettings()[KEY];
    if (!s.enabled) return;

    // TODO: 여기에 Butter 기능 구현
    // 프롬프트 생성 직전에 개입해야 하면:
    // registerInterceptor(async (chat, contextSize, abort, type) => { ... });
}
