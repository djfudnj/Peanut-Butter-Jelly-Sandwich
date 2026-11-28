// butterknife.js - 공통 유틸 + 인터셉터 등록소
const interceptors = [];

// 모듈에서 호출: registerInterceptor(async (chat, contextSize, abort, type) => { ... })
export function registerInterceptor(fn) {
    if (!interceptors.includes(fn)) interceptors.push(fn);
}

export async function runInterceptors(chat, contextSize, abort, type) {
    for (const fn of interceptors) {
        try {
            await fn(chat, contextSize, abort, type);
        } catch (e) {
            console.error('[PB&J] interceptor error', e);
        }
    }
}
