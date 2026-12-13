// Offline stand-in for every model provider when `smoke_no_llm` is on: no network, no keys, empty answers.
export class NoLlm {
    constructor(model_name = null) {
        this.model_name = model_name || 'no_llm';
        this.blockedCalls = 0;
    }
    block(kind) {
        if (this.blockedCalls++ === 0) console.log(`[smoke_no_llm] ${kind} call skipped; no AI API is contacted`);
    }
    sendRequest() { this.block('model'); return Promise.resolve(''); }
    sendVisionRequest() { this.block('vision'); return Promise.resolve(''); }
    sendToolRequest() {
        this.block('tool');
        const response = ['', []];
        response.usage = { input_tokens: 0, output_tokens: 0, cost: 0 };
        return Promise.resolve(response);
    }
    embed() { return Promise.reject(new Error('smoke_no_llm: embeddings are disabled')); }
}
