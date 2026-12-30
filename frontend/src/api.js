// `timeout` (ms) is for requests that must not hang on a dead connection.
// Errors without a `status` mean the server was never reached.
export async function api(path, { token, method = "GET", body, timeout } = {}) {
    const controller = timeout ? new AbortController() : null;
    const timer = timeout && setTimeout(() => controller.abort(), timeout);
    let res, data;
    try {
        res = await fetch (`/api/${path}`, {
            method,
            headers : {
                "Content-Type" : "application/json",
                ...(token && { Authorization: `Token ${token}`}),
            },
            body : body && JSON.stringify(body),
            signal : controller?.signal,
        });
        data = await res.json().catch((e) => {
            if (e.name === "AbortError") throw e;
            return {};
        });
    } catch (e) {
        throw e.name === "AbortError" ? new Error("The server took too long to answer.") : e;
    } finally {
        clearTimeout(timer);
    }

    if (!res.ok) throw apiError(res.status, data);
    return data
}

function apiError(status, data) {
    const error = new Error(data.error || data.detail || "Something went wrong.");
    error.status = status;
    error.data = data;
    return error;
}

// XMLHttpRequest because fetch can't report upload progress.
export function upload(path, { token, form, onProgress, timeout }) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `/api/${path}`);
        xhr.setRequestHeader("Authorization", `Token ${token}`);
        xhr.timeout = timeout;
        xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
        xhr.onload = () => {
            let data = {};
            try { data = JSON.parse(xhr.responseText); } catch { /* e.g. an HTML error page from Nginx */ }
            if (xhr.status >= 200 && xhr.status < 300) resolve(data);
            else reject(apiError(xhr.status, xhr.status === 413 ? { error: "That image is too large to upload." } : data));
        };
        xhr.onerror = () => reject(new Error("Could not reach the server."));
        xhr.ontimeout = () => reject(new Error("The upload took too long."));
        xhr.send(form);
    });
}
