const BREVO_CONTACTS_ENDPOINT = "https://api.brevo.com/v3/contacts";

async function getBrevoErrorDetails(response) {
    try {
        const body = await response.json();
        return [body?.code, body?.message]
            .filter(value => typeof value === "string" && value)
            .join(": ");
    } catch (error) {
        console.error("Could not read Brevo contact error details:", error);
        return "";
    }
}

export async function addBrevoUserContact(user) {
    const apiKey = process.env.BREVO_API_KEY?.trim() || process.env.API_KEY?.trim();
    const rawUserListId = process.env.BREVO_USER_LIST_ID?.trim();
    const userListId = Number(rawUserListId);
    const country = String(user.country || "").trim();

    if (!apiKey || !rawUserListId) {
        console.error(
            `Brevo contact sync is not configured. Missing: ${[
                !apiKey && "API_KEY (or BREVO_API_KEY)",
                !rawUserListId && "BREVO_USER_LIST_ID",
            ].filter(Boolean).join(", ")}.`
        );
        return false;
    }

    if (!Number.isSafeInteger(userListId) || userListId <= 0) {
        console.error("BREVO_USER_LIST_ID must be a positive integer.");
        return false;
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
            console.error(
                `Brevo rejected the contact request with HTTP ${response.status}${providerError ? `: ${providerError}` : ""}.`
            );
            return false;
        } else {
            console.log(
                `Brevo contact request successful (HTTP ${response.status}; COUNTRY ${country ? "included" : "empty"}).`
            );
        }

        return true;
    } catch (error) {
        console.error("Brevo contact-list request failed:", error);
        return false;
    } finally {
        clearTimeout(timeout);
    }
}
