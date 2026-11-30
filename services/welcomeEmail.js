const BREVO_EMAIL_ENDPOINT = "https://api.brevo.com/v3/smtp/email";

function escapeHtml(value) {
    return String(value || "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "\"": "&quot;",
        "'": "&#39;",
    })[character]);
}

export async function sendWelcomeEmail(user) {
    const apiKey = process.env.BREVO_API_KEY?.trim() || process.env.API_KEY?.trim();
    const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();

    if (!apiKey || !senderEmail) {
        console.error("Welcome email is not configured. Set BREVO_API_KEY (or API_KEY) and BREVO_SENDER_EMAIL.");
        return false;
    }

    const firstName = String(user.firstname || "").trim();
    const recipientName = [firstName, user.lastname].filter(Boolean).join(" ");
    const greeting = firstName || "there";
    const senderName = process.env.BREVO_SENDER_NAME?.trim() || "My Debt Tracker";
    const message = {
        sender: { email: senderEmail, name: senderName },
        to: [{
            email: user.email,
            ...(recipientName ? { name: recipientName } : {}),
        }],
        subject: "Welcome to My Debt Tracker!",
        htmlContent: `<html><body><p>Hello ${escapeHtml(greeting)},</p><p>Welcome to <strong>My Debt Tracker!</strong></p><p>We're excited to have you on board. Your account has been successfully created, and your workshop management journey starts here.</p><p>With My Debt Tracker, you can manage customers, vehicles, services, spare parts, estimates, invoices, expenses, taxes, reports, and much more — all in one place.</p><p>We're here to help you save time, stay organized, and focus on growing your workshop.</p><p><strong>Let's make managing your workshop easier than ever!</strong></p><p>Best Regards,<br><strong>Team My Debt Tracker</strong></p></body></html>`,
        textContent: `Hello ${greeting},\n\nWelcome to My Debt Tracker!\n\nWe're excited to have you on board. Your account has been successfully created, and your workshop management journey starts here.\n\nWith My Debt Tracker, you can manage customers, vehicles, services, spare parts, estimates, invoices, expenses, taxes, reports, and much more — all in one place.\n\nWe're here to help you save time, stay organized, and focus on growing your workshop.\n\nLet's make managing your workshop easier than ever!\n\nBest Regards,\nTeam My Debt Tracker`,
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    try {
        const response = await fetch(BREVO_EMAIL_ENDPOINT, {
            method: "POST",
            headers: {
                accept: "application/json",
                "api-key": apiKey,
                "content-type": "application/json",
            },
            body: JSON.stringify(message),
            signal: controller.signal,
        });

        if (!response.ok) {
            let providerError = "";
            try {
                const body = await response.json();
                providerError = [body?.code, body?.message].filter(value => typeof value === "string").join(": ");
            } catch (error) {
                console.error("Could not read Brevo error details:", error);
            }
            console.error(
                `Brevo rejected the welcome email with HTTP ${response.status}${providerError ? `: ${providerError}` : ""}.`
            );
            return false;
        } else {
            console.log(`Welcome email sent to ${user.email} via Brevo.`);
        }
        return true;
    } catch (error) {
        console.error("Brevo welcome email request failed:", error);
        return false;
    } finally {
        clearTimeout(timeout);
    }
}
