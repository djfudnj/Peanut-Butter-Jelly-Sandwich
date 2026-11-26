// crust.js - Crust
// 하는 일: 미정 (빈 껍데기)
// 설정 키: getAllSettings().crust
// 의존: settings.js, butterknife.js
import { getAllSettings } from './settings.js';
import { registerInterceptor } from './butterknife.js';

const KEY = 'crust';

export function init() {
    const s = getAllSettings()[KEY];
    if (!s.enabled) return;

    // TODO: 여기에 Crust 기능 구현
    // 프롬프트 생성 직전에 개입해야 하면:
    // registerInterceptor(async (chat, contextSize, abort, type) => { ... });
}
