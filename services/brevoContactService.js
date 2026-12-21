const BREVO_CONTACTS_ENDPOINT = "https://api.brevo.com/v3/contacts";

async function getBrevoErrorDetails(response) {
    try {
        const body = await response.json();
        return [body?.code, body?.message]
            .filter(value => typeof value === "string" && value)
            .join(": ");
    } catch (error) {
        throw new Error(`Could not read Brevo error details: ${error.message}`);
    }
}

export async function addBrevoUserContact(user) {
    const apiKey = process.env.BREVO_API_KEY?.trim() || process.env.API_KEY?.trim();
    const rawUserListId = process.env.BREVO_USER_LIST_ID?.trim();
    const userListId = Number(rawUserListId);
    const country = String(user.country || "").trim();

    if (!apiKey || !rawUserListId) {
        throw new Error("Brevo contact sync is not configured. Set BREVO_API_KEY (or API_KEY) and BREVO_USER_LIST_ID.");
    }

    if (!Number.isSafeInteger(userListId) || userListId <= 0) {
        throw new Error("BREVO_USER_LIST_ID must be a positive integer.");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    try {
        const response = await fetch(BREVO_CONTACTS_ENDPOINT, {
            method: "POST",
            headers: {
                accept: "application/json",
                "api-key": apiKey,
                "content-type": "application/json",
            },
            body: JSON.stringify({
                email: user.email,
                attributes: {
                    FIRSTNAME: String(user.firstname || "").trim(),
                    LASTNAME: String(user.lastname || "").trim(),
                    COUNTRY: country,
                },
                listIds: [userListId],
                updateEnabled: true,
            }),
            signal: controller.signal,
        });
        if (!response.ok) {
            const providerError = await getBrevoErrorDetails(response);
            return false;
        }

        return true;
    } catch (error) {
        return false;
    } finally {
        clearTimeout(timeout);
    }
}
