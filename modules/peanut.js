// peanut.js - Peanut
// 하는 일: 캐릭터별 alter 프사 + 디스크립션
// 설정 키: getAllSettings().peanut
// 의존: settings.js, butterknife.js
import { getAllSettings } from './settings.js';
import { registerInterceptor } from './butterknife.js';

const KEY = 'peanut';

export function init() {
    const s = getAllSettings()[KEY];
    if (!s.enabled) return;

    // TODO: 여기에 Peanut 기능 구현
    // 프롬프트 생성 직전에 개입해야 하면:
    // registerInterceptor(async (chat, contextSize, abort, type) => { ... });
}
