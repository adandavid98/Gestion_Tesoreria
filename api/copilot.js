const GEMINI_MODELS = [
    process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    'gemini-3-flash-preview',
    'gemini-2.5-flash'
];

module.exports = async (req, res) => {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
        return res.status(503).json({
            error: 'NO_SERVER_KEY',
            fallback: true
        });
    }

    let body = req.body;
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (_) {
            return res.status(400).json({ error: 'INVALID_JSON', fallback: true });
        }
    }

    const systemPrompt = typeof body?.systemPrompt === 'string' ? body.systemPrompt.trim() : '';
    const userMessage = typeof body?.userMessage === 'string' ? body.userMessage.trim() : '';
    const history = Array.isArray(body?.history) ? body.history : [];

    if (!userMessage) {
        return res.status(400).json({ error: 'EMPTY_MESSAGE', fallback: true });
    }

    const contents = [];
    for (const item of history.slice(-8)) {
        if (!item || typeof item.text !== 'string' || !item.text.trim()) continue;
        const role = item.role === 'model' ? 'model' : 'user';
        contents.push({
            role,
            parts: [{ text: item.text.slice(0, 2000) }]
        });
    }
    contents.push({
        role: 'user',
        parts: [{ text: userMessage.slice(0, 2000) }]
    });

    const payload = {
        contents,
        generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 900
        }
    };

    if (systemPrompt) {
        payload.systemInstruction = {
            parts: [{ text: systemPrompt.slice(0, 12000) }]
        };
    }

    let lastStatus = 502;
    let lastMessage = 'GEMINI_ERROR';

    for (const model of [...new Set(GEMINI_MODELS)]) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 12000);

        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': apiKey
                },
                body: JSON.stringify(payload),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                lastStatus = response.status;
                lastMessage = errData.error?.message || `HTTP_${response.status}`;

                if (response.status === 429) {
                    return res.status(429).json({
                        error: 'QUOTA_EXCEEDED',
                        detail: lastMessage,
                        fallback: true
                    });
                }
                if (response.status === 404 || response.status === 400) {
                    continue;
                }
                break;
            }

            const data = await response.json();
            const parts = data.candidates?.[0]?.content?.parts;
            const reply = Array.isArray(parts)
                ? parts.map((p) => p.text || '').join('').trim()
                : '';

            if (!reply) {
                lastStatus = 502;
                lastMessage = 'EMPTY_RESPONSE';
                continue;
            }

            return res.status(200).json({ reply, model });
        } catch (err) {
            clearTimeout(timeoutId);
            lastStatus = err.name === 'AbortError' ? 504 : 502;
            lastMessage = err.message || 'NETWORK_ERROR';
        }
    }

    return res.status(lastStatus).json({
        error: lastMessage,
        fallback: true
    });
};
