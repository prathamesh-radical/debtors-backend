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

export async function sendRegistrationVerificationEmail(email, code, firstName) {
    const apiKey = process.env.BREVO_API_KEY?.trim() || process.env.API_KEY?.trim();
    const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();

    if (!apiKey || !senderEmail) {
        throw new Error("Brevo email verification is not configured. Set API_KEY (or BREVO_API_KEY) and BREVO_SENDER_EMAIL.");
    }

    const appName = "My Debt Tracker";
    const greeting = String(firstName || "").trim() || "there";
    const senderName = process.env.BREVO_SENDER_NAME?.trim() || appName;
    const message = {
        sender: { email: senderEmail, name: senderName },
        to: [{ email }],
        subject: `Verify your ${appName} email address`,
        textContent: `Hello ${greeting},\n\nWe received a request to verify your email address for your ${appName} account.\n\nPlease use the verification code below to confirm your email address:\n\n# ${code}\nThis code is valid for 10 minutes. Enter this code in the app to complete your email verification.\n\nSecurity Reminder:\n- Do not share this verification code with anyone.\n- If you didn't request this verification, you can safely ignore this email.\n\nThank you!\n\nBest regards,\nThe ${appName} Team`,
        htmlContent: `<html><body><p>Hello ${escapeHtml(greeting)},</p><p>We received a request to verify your email address for your ${appName} account.</p><p>Please use the verification code below to confirm your email address:</p><h1>${escapeHtml(code)}</h1><p>This code is valid for <strong>10 minutes</strong>. Enter this code in the app to complete your email verification.</p><p><strong>Security Reminder:</strong></p><ul><li>Do not share this verification code with anyone.</li><li>If you didn't request this verification, you can safely ignore this email.</li></ul><p>Thank you!</p><p>Best regards,<br><strong>The ${appName} Team</strong></p></body></html>`,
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
                providerError = [body?.code, body?.message]
                    .filter(value => typeof value === "string")
                    .join(": ");
            } catch (error) {
                console.error("Could not read Brevo email verification error details:", error);
            }
            throw new Error(
                `Brevo rejected the email verification message with HTTP ${response.status}${providerError ? `: ${providerError}` : ""}.`
            );
        }
    } finally {
        clearTimeout(timeout);
    }
}
