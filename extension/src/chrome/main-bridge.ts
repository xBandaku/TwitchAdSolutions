(() => {
    const pending = new Map<number, (value: { body?: string; status?: number } | null) => void>();
    let port: MessagePort | null = null;
    let seq = 0;
    const origFetch = window.fetch.bind(window);
    const OrigWorker = window.Worker;

    function ask(kind: string, payload: Record<string, unknown>): Promise<{ body?: string; status?: number } | null> {
        return new Promise(resolve => {
            if (!port) { resolve(null); return; }
            const id = ++seq;
            pending.set(id, resolve);
            port.postMessage({ id, kind, payload });
            setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve(null); } }, 2500);
        });
    }

    function interesting(url: string, body?: string): boolean {
        return /\.m3u8(?:$|\?)/i.test(url) || (/gql\.twitch\.tv\/gql/i.test(url) && (!body || /FetchAds|fetchAds/.test(body)));
    }

    async function rewriteResponse(url: string, response: Response, requestBody?: string): Promise<Response> {
        if (!interesting(url, requestBody) || !response.ok) return response;
        const text = await response.clone().text();
        const rewritten = await ask('rewrite', {
            url, status: response.status, contentType: response.headers.get('content-type') || '', body: text, requestBody
        });
        if (!rewritten || rewritten.body === undefined) return response;
        return new Response(rewritten.body, { status: rewritten.status || response.status, headers: response.headers });
    }

    window.fetch = function(...args: [RequestInfo | URL, RequestInit?]): Promise<Response> {
        const input = args[0];
        const init = args[1];
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const requestBody = typeof init?.body === 'string' ? init.body : undefined;
        if (!interesting(url, requestBody)) return origFetch.apply(window, args);
        return (async () => {
            const response = await origFetch.apply(window, args);
            try { return await rewriteResponse(url, response, requestBody); } catch { return response; }
        })();
    };

    function wrapWorkerSource(sourceUrl: string): string {
        return '(()=>{const _f=fetch;fetch=async function(i,n){const u=typeof i==="string"?i:(i&&i.url)||"";const r=await _f.call(this,i,n);'
            + 'if(!/\\.m3u8(?:$|\\?)/i.test(u)||!r.ok)return r;const t=await r.clone().text();'
            + 'const b=await new Promise(res=>{const id=Math.random().toString(36).slice(2);'
            + 'const h=e=>{if(e.data&&e.data.tasId===id){self.removeEventListener("message",h);res(e.data.body);}};'
            + 'self.addEventListener("message",h);self.postMessage({tasWorker:1,id,url:u,status:r.status,body:t,contentType:r.headers.get("content-type")||""});'
            + 'setTimeout(()=>{self.removeEventListener("message",h);res(null);},2500);});'
            + 'return b==null?r:new Response(b,{status:r.status,headers:r.headers});};'
            + 'importScripts(' + JSON.stringify(sourceUrl) + ');})();';
    }

    window.Worker = function(scriptURL: string | URL, options?: WorkerOptions) {
        const href = String(scriptURL);
        const worker = href.startsWith('blob:')
            ? new OrigWorker(URL.createObjectURL(new Blob([wrapWorkerSource(href)], { type: 'text/javascript' })), options)
            : new OrigWorker(scriptURL, options);
        worker.addEventListener('message', event => {
            const data = event.data;
            if (!data || !data.tasWorker) return;
            event.stopImmediatePropagation();
            ask('rewrite', data).then(result => {
                worker.postMessage({ tasId: data.id, body: result && result.body !== undefined ? result.body : data.body });
            });
        }, true);
        return worker;
    } as unknown as typeof Worker;
    window.Worker.prototype = OrigWorker.prototype;

    window.addEventListener('message', event => {
        if (event.source !== window || event.data !== 'tas-ext-port' || !event.ports[0]) return;
        port = event.ports[0];
        port.onmessage = message => {
            const resolve = pending.get(message.data.id);
            if (!resolve) return;
            pending.delete(message.data.id);
            resolve(message.data);
        };
    });
})();
