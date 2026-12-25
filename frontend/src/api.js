export async function api(path, { token, method = "GET", body } = {}) {
    const res = await fetch (`/api/${path}`, {
        method,
        headers : {
            "Content-Type" : "application/json",
            ...(token && { Authorization: `Token ${token}`}),
        },
        body : body && JSON.stringify(body),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const error = new Error(data.error || data.detail || "Something went wrong.");
        error.status = res.status;
        error.data = data;
        throw error;
    }
    
    return data
}