// The room process uses this transport only after it has checked the request.
export const providerFetch: typeof fetch = (...args) => fetch(...args);
