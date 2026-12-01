const BREVO_EMAIL_ENDPOINT = "https://api.brevo.com/v3/smtp/email";

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "\"": "&quot;",
        "'": "&#39;",
    })[character]);
}

export async function sendPasswordResetEmail(email, code, firstName) {
    const apiKey = process.env.BREVO_API_KEY?.trim() || process.env.API_KEY?.trim();
    const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();

    if (!apiKey || !senderEmail) {
        throw new Error("Brevo password reset email is not configured. Set API_KEY (or BREVO_API_KEY) and BREVO_SENDER_EMAIL.");
    }

    const appName = "My Debt Tracker";
    const recipientFirstName = String(firstName || "").trim() || "there";
    const greeting = escapeHtml(recipientFirstName);
    const senderName = process.env.BREVO_SENDER_NAME?.trim() || "My Debt Tracker";
    const message = {
        sender: { email: senderEmail, name: senderName },
        to: [{ email }],
        subject: `Reset your ${appName} password`,
        textContent: `Hello ${recipientFirstName},\n\nWe received a request to reset the password for your ${appName} account.\n\nTo proceed with resetting your password, please use the verification code below:\n\n# ${code}\nThis code is valid for 10 minutes. Enter this code in the app to verify your identity and create a new password.\n\nSecurity Reminder:\n- Never share this verification code with anyone.\n- If you didn't request a password reset, please ignore this email. Your current password will remain unchanged.\n\nThank you for using ${appName}!\n\nBest regards,\nThe ${appName} Team`,
        htmlContent: `<html><body><p>Hello ${greeting},</p><p>We received a request to reset the password for your ${appName} account.</p><p>To proceed with resetting your password, please use the verification code below:</p><h1>${escapeHtml(code)}</h1><p>This code is valid for <strong>10 minutes</strong>. Enter this code in the app to verify your identity and create a new password.</p><p><strong>Security Reminder:</strong></p><ul><li>Never share this verification code with anyone.</li><li>If you didn't request a password reset, please ignore this email. Your current password will remain unchanged.</li></ul><p>Thank you for using ${appName}!</p><p>Best regards,<br><strong>The ${appName} Team</strong></p></body></html>`,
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
                console.log("Could not read Brevo password reset email error details:", error);
            }
            throw new Error(
                `Brevo rejected the password reset email with HTTP ${response.status}${providerError ? `: ${providerError}` : ""}.`
            );
        } else {
            console.log(`Sent password reset email to ${email} via Brevo.`);
        }
    } finally {
        clearTimeout(timeout);
    }
}
