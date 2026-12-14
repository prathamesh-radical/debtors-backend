import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import dotenv from "dotenv";
import db from "../db/DbConnect.js";
import { OAuth2Client } from 'google-auth-library';
import { randomBytes, randomInt } from "node:crypto";
import { sendWelcomeEmail } from "../services/welcomeEmail.js";
import { addBrevoUserContact } from "../services/brevoContactService.js";
import { sendPasswordResetEmail } from "../services/passwordResetEmail.js";
import { sendRegistrationVerificationEmail } from "../services/registrationVerificationEmail.js";

dotenv.config();

const googleClient = new OAuth2Client(process.env.GOOGLE_WEB_CLIENT_ID);
let passwordResetTablePromise;
let registrationEmailCodeTablePromise;
let userEmailVerificationTablePromise;
let accountEmailChangeCodeTablePromise;

const ensurePasswordResetTable = async () => {
    if (!passwordResetTablePromise) {
        passwordResetTablePromise = db.promise().query(`
            CREATE TABLE IF NOT EXISTS password_reset_codes (
                email VARCHAR(255) NOT NULL PRIMARY KEY,
                code_hash VARCHAR(255) NOT NULL,
                expires_at DATETIME NOT NULL,
                verified_at DATETIME NULL,
                attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB
        `).catch((error) => {
            console.log("error", error);
            passwordResetTablePromise = null;
            throw error;
        });
    }

    await passwordResetTablePromise;
};

const ensureRegistrationEmailCodeTable = async () => {
    if (!registrationEmailCodeTablePromise) {
        registrationEmailCodeTablePromise = db.promise().query(`
            CREATE TABLE IF NOT EXISTS registration_email_codes (
                email VARCHAR(255) NOT NULL PRIMARY KEY,
                code_hash VARCHAR(255) NOT NULL,
                expires_at DATETIME NOT NULL,
                verified_at DATETIME NULL,
                attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB
        `).catch((error) => {
            registrationEmailCodeTablePromise = null;
            throw error;
        });
    }

    await registrationEmailCodeTablePromise;
};

const ensureUserEmailVerificationTable = async () => {
    if (!userEmailVerificationTablePromise) {
        userEmailVerificationTablePromise = db.promise().query(`
            CREATE TABLE IF NOT EXISTS user_email_verifications (
                user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
                email VARCHAR(255) NOT NULL,
                verified_at DATETIME NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_user_email_verifications_email (email)
            ) ENGINE=InnoDB
        `).catch((error) => {
            userEmailVerificationTablePromise = null;
            throw error;
        });
    }

    await userEmailVerificationTablePromise;
};

const ensureAccountEmailChangeCodeTable = async () => {
    if (!accountEmailChangeCodeTablePromise) {
        accountEmailChangeCodeTablePromise = db.promise().query(`
            CREATE TABLE IF NOT EXISTS account_email_change_codes (
                user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
                email VARCHAR(255) NOT NULL,
                code_hash VARCHAR(255) NOT NULL,
                expires_at DATETIME NOT NULL,
                attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_account_email_change_codes_email (email)
            ) ENGINE=InnoDB
        `).catch((error) => {
            accountEmailChangeCodeTablePromise = null;
            throw error;
        });
    }

    await accountEmailChangeCodeTablePromise;
};

const normalizeEmail = (email) => typeof email === "string" ? email.trim().toLowerCase() : "";

const sendRegistrationWelcomeEmail = async (user) => {
    let claimed = false;
    let brevoContactAdded = false;
    let emailSent = false;

    try {
        const [claimResult] = await db.promise().query(
            "UPDATE users SET email_status = 'sending' WHERE id = ? AND email_status = 'pending'",
            [user.id]
        );
        if (claimResult.affectedRows !== 1) {
            return { brevoContactAdded, welcomeEmailSent: emailSent };
        }

        claimed = true;
        brevoContactAdded = await addBrevoUserContact(user);
        if (!brevoContactAdded) {
            await db.promise().query(
                "UPDATE users SET email_status = 'pending' WHERE id = ? AND email_status = 'sending'",
                [user.id]
            );
            return { brevoContactAdded, welcomeEmailSent: emailSent };
        }

        emailSent = await sendWelcomeEmail(user);
        await db.promise().query(
            "UPDATE users SET email_status = ? WHERE id = ? AND email_status = 'sending'",
            [emailSent ? 'sent' : 'pending', user.id]
        );
        return { brevoContactAdded, welcomeEmailSent: emailSent };
    } catch (error) {
        console.error("Registration welcome email and contact sync could not be completed:", error);
        if (claimed && !emailSent) {
            try {
                await db.promise().query(
                    "UPDATE users SET email_status = 'pending' WHERE id = ? AND email_status = 'sending'",
                    [user.id]
                );
            } catch (resetError) {
                console.error("Could not reset the first-login welcome email status:", resetError);
            }
        }
        return { brevoContactAdded, welcomeEmailSent: emailSent };
    }
};

const RequestRegistrationEmailCode = async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const firstName = typeof req.body?.firstname === "string" ? req.body.firstname.trim() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ message: "Please enter a valid email address.", success: false });
    }
    if (!process.env.JWT_SECRET) {
        console.error("JWT_SECRET is not configured.");
        return res.status(500).json({ message: "Unable to verify email addresses right now.", success: false });
    }

    try {
        await ensureRegistrationEmailCodeTable();
        const [users] = await db.promise().query(
            "SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1",
            [email]
        );
        if (users.length > 0) {
            return res.status(409).json({ message: "An account already exists with this email address.", success: false });
        }

        const code = String(randomInt(100000, 1000000));
        const codeHash = await bcrypt.hash(code, 10);
        await db.promise().query(
            `INSERT INTO registration_email_codes (email, code_hash, expires_at, verified_at, attempts)
             VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 10 MINUTE), NULL, 0)
             ON DUPLICATE KEY UPDATE
                code_hash = VALUES(code_hash),
                expires_at = VALUES(expires_at),
                verified_at = NULL,
                attempts = 0`,
            [email, codeHash]
        );

        try {
            await sendRegistrationVerificationEmail(email, code, firstName);
        } catch (mailError) {
            console.error("Registration verification email could not be sent:", mailError);
            await db.promise().query(
                "DELETE FROM registration_email_codes WHERE email = ? AND code_hash = ?",
                [email, codeHash]
            );
            throw mailError;
        }

        return res.status(200).json({ message: "Verification code sent to your email.", success: true });
    } catch (error) {
        console.error("Registration verification code request failed:", error);
        return res.status(500).json({ message: "We could not send a verification code right now. Please try again.", success: false });
    }
};

const VerifyRegistrationEmailCode = async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
        return res.status(400).json({ message: "A valid email address and 6-digit code are required.", success: false });
    }
    if (!process.env.JWT_SECRET) {
        console.error("JWT_SECRET is not configured.");
        return res.status(500).json({ message: "Unable to verify the email right now.", success: false });
    }

    let connection;
    try {
        await ensureRegistrationEmailCodeTable();
        connection = await db.promise().getConnection();
        await connection.beginTransaction();
        const [codes] = await connection.query(
            `SELECT code_hash FROM registration_email_codes
             WHERE email = ? AND expires_at > UTC_TIMESTAMP() AND attempts < 5
             FOR UPDATE`,
            [email]
        );
        if (codes.length === 0) {
            await connection.rollback();
            return res.status(400).json({ message: "The verification code is invalid or has expired.", success: false });
        }
        if (!(await bcrypt.compare(code, codes[0].code_hash))) {
            await connection.query(
                "UPDATE registration_email_codes SET attempts = attempts + 1 WHERE email = ? AND attempts < 5",
                [email]
            );
            await connection.commit();
            return res.status(400).json({ message: "The verification code is invalid or has expired.", success: false });
        }

        const [users] = await connection.query(
            "SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1",
            [email]
        );
        if (users.length > 0) {
            await connection.rollback();
            return res.status(409).json({ message: "An account already exists with this email address.", success: false });
        }

        await connection.query(
            "UPDATE registration_email_codes SET verified_at = UTC_TIMESTAMP() WHERE email = ?",
            [email]
        );
        await connection.commit();
        connection.release();
        connection = null;
        const emailVerificationToken = jwt.sign(
            { email, purpose: "registration-email-verification" },
            process.env.JWT_SECRET,
            { expiresIn: "15m" }
        );
        return res.status(200).json({
            message: "Email address verified.",
            success: true,
            emailVerificationToken
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error("Email verification transaction rollback failed:", rollbackError);
            }
        }
        console.error("Registration email verification failed:", error);
        return res.status(500).json({ message: "Unable to verify the email right now.", success: false });
    } finally {
        if (connection) {
            connection.release();
        }
    }
};

const RequestAccountEmailCode = async (req, res) => {
    let codeHash;
    let email;
    try {
        await ensureRegistrationEmailCodeTable();
        await ensureUserEmailVerificationTable();
        const [users] = await db.promise().query(
            `SELECT u.email, u.firstname, v.user_id AS verified_user_id
             FROM users u
             LEFT JOIN user_email_verifications v
               ON v.user_id = u.id AND v.email = LOWER(u.email)
             WHERE u.id = ? LIMIT 1`,
            [req.userId]
        );
        if (users.length === 0) {
            return res.status(404).json({ message: "User not found.", success: false });
        }

        const user = users[0];
        if (user.verified_user_id) {
            return res.status(200).json({ message: "Your email address is already verified.", success: true, emailVerified: true });
        }

        email = normalizeEmail(user.email);
        const code = String(randomInt(100000, 1000000));
        codeHash = await bcrypt.hash(code, 10);
        await db.promise().query(
            `INSERT INTO registration_email_codes (email, code_hash, expires_at, verified_at, attempts)
             VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 10 MINUTE), NULL, 0)
             ON DUPLICATE KEY UPDATE
                code_hash = VALUES(code_hash),
                expires_at = VALUES(expires_at),
                verified_at = NULL,
                attempts = 0`,
            [email, codeHash]
        );

        try {
            await sendRegistrationVerificationEmail(email, code, user.firstname);
        } catch (mailError) {
            console.error("Account email verification message could not be sent:", mailError);
            await db.promise().query(
                "DELETE FROM registration_email_codes WHERE email = ? AND code_hash = ?",
                [email, codeHash]
            );
            throw mailError;
        }

        return res.status(200).json({ message: "Verification code sent to your account email.", success: true });
    } catch (error) {
        console.error("Account email verification code request failed:", error);
        return res.status(500).json({ message: "We could not send a verification code right now. Please try again.", success: false });
    }
};

const VerifyAccountEmailCode = async (req, res) => {
    const code = String(req.body?.code || "");
    if (!/^\d{6}$/.test(code)) {
        return res.status(400).json({ message: "A 6-digit verification code is required.", success: false });
    }

    let connection;
    try {
        await ensureRegistrationEmailCodeTable();
        await ensureUserEmailVerificationTable();
        connection = await db.promise().getConnection();
        await connection.beginTransaction();

        const [records] = await connection.query(
            `SELECT u.email, c.code_hash
             FROM users u
             JOIN registration_email_codes c ON c.email = LOWER(u.email)
             WHERE u.id = ? AND c.expires_at > UTC_TIMESTAMP() AND c.attempts < 5
             FOR UPDATE`,
            [req.userId]
        );
        if (records.length === 0) {
            await connection.rollback();
            return res.status(400).json({ message: "The verification code is invalid or has expired.", success: false });
        }

        if (!(await bcrypt.compare(code, records[0].code_hash))) {
            await connection.query(
                "UPDATE registration_email_codes SET attempts = attempts + 1 WHERE email = ? AND attempts < 5",
                [normalizeEmail(records[0].email)]
            );
            await connection.commit();
            return res.status(400).json({ message: "The verification code is invalid or has expired.", success: false });
        }

        const email = normalizeEmail(records[0].email);
        await connection.query(
            `INSERT INTO user_email_verifications (user_id, email, verified_at)
             VALUES (?, ?, UTC_TIMESTAMP())
             ON DUPLICATE KEY UPDATE email = VALUES(email), verified_at = VALUES(verified_at)`,
            [req.userId, email]
        );
        await connection.query(
            "DELETE FROM registration_email_codes WHERE email = ?",
            [email]
        );
        await connection.commit();
        return res.status(200).json({
            message: "Your email address has been verified.",
            success: true,
            emailVerified: true
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error("Account email verification rollback failed:", rollbackError);
            }
        }
        console.error("Account email verification failed:", error);
        return res.status(500).json({ message: "Unable to verify your email right now.", success: false });
    } finally {
        if (connection) {
            connection.release();
        }
    }
};

const RequestAccountEmailChangeCode = async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ message: "Please enter a valid email address.", success: false });
    }

    let codeHash;
    try {
        await ensureAccountEmailChangeCodeTable();
        const [users] = await db.promise().query(
            "SELECT email, firstname FROM users WHERE id = ? LIMIT 1",
            [req.userId]
        );
        if (users.length === 0) {
            return res.status(404).json({ message: "User not found.", success: false });
        }

        const user = users[0];
        if (email === normalizeEmail(user.email)) {
            return res.status(400).json({ message: "This email address is already on your account.", success: false });
        }

        const [existingUsers] = await db.promise().query(
            "SELECT id FROM users WHERE LOWER(email) = ? AND id <> ? LIMIT 1",
            [email, req.userId]
        );
        if (existingUsers.length > 0) {
            return res.status(409).json({ message: "This email address is already in use.", success: false });
        }

        const code = String(randomInt(100000, 1000000));
        codeHash = await bcrypt.hash(code, 10);
        await db.promise().query(
            `INSERT INTO account_email_change_codes (user_id, email, code_hash, expires_at, attempts)
             VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 10 MINUTE), 0)
             ON DUPLICATE KEY UPDATE
                email = VALUES(email),
                code_hash = VALUES(code_hash),
                expires_at = VALUES(expires_at),
                attempts = 0`,
            [req.userId, email, codeHash]
        );

        try {
            await sendRegistrationVerificationEmail(email, code, user.firstname);
        } catch (mailError) {
            console.error("Email change verification message could not be sent:", mailError);
            await db.promise().query(
                "DELETE FROM account_email_change_codes WHERE user_id = ? AND code_hash = ?",
                [req.userId, codeHash]
            );
            throw mailError;
        }

        return res.status(200).json({
            message: "Verification code sent to your new email address.",
            success: true,
            email
        });
    } catch (error) {
        console.error("Email change verification code request failed:", error);
        return res.status(500).json({ message: "We could not send a verification code right now. Please try again.", success: false });
    }
};

const VerifyAccountEmailChangeCode = async (req, res) => {
    const code = String(req.body?.code || "");
    const requestedEmail = normalizeEmail(req.body?.email);
    if (!/^\d{6}$/.test(code)) {
        return res.status(400).json({ message: "A 6-digit verification code is required.", success: false });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requestedEmail)) {
        return res.status(400).json({ message: "Please enter a valid email address.", success: false });
    }

    let connection;
    try {
        await ensureAccountEmailChangeCodeTable();
        await ensureUserEmailVerificationTable();
        connection = await db.promise().getConnection();
        await connection.beginTransaction();

        const [records] = await connection.query(
            `SELECT c.email, c.code_hash, u.firstname, u.lastname
             FROM account_email_change_codes c
             JOIN users u ON u.id = c.user_id
             WHERE c.user_id = ? AND c.expires_at > UTC_TIMESTAMP() AND c.attempts < 5
             FOR UPDATE`,
            [req.userId]
        );
        if (records.length === 0 || normalizeEmail(records[0].email) !== requestedEmail) {
            await connection.rollback();
            return res.status(400).json({ message: "The verification code is invalid or has expired.", success: false });
        }

        if (!(await bcrypt.compare(code, records[0].code_hash))) {
            await connection.query(
                "UPDATE account_email_change_codes SET attempts = attempts + 1 WHERE user_id = ? AND attempts < 5",
                [req.userId]
            );
            await connection.commit();
            return res.status(400).json({ message: "The verification code is invalid or has expired.", success: false });
        }

        const [existingUsers] = await connection.query(
            "SELECT id FROM users WHERE LOWER(email) = ? AND id <> ? LIMIT 1",
            [requestedEmail, req.userId]
        );
        if (existingUsers.length > 0) {
            await connection.rollback();
            return res.status(409).json({ message: "This email address is already in use.", success: false });
        }

        const firstName = typeof req.body.firstName === "string" ? req.body.firstName.trim() : records[0].firstname;
        const lastName = typeof req.body.lastName === "string" ? req.body.lastName.trim() : records[0].lastname;
        await connection.query(
            "UPDATE users SET firstname = ?, lastname = ?, email = ? WHERE id = ?",
            [firstName, lastName, requestedEmail, req.userId]
        );
        await connection.query(
            `INSERT INTO user_email_verifications (user_id, email, verified_at)
             VALUES (?, ?, UTC_TIMESTAMP())
             ON DUPLICATE KEY UPDATE email = VALUES(email), verified_at = VALUES(verified_at)`,
            [req.userId, requestedEmail]
        );
        await connection.query(
            "DELETE FROM account_email_change_codes WHERE user_id = ?",
            [req.userId]
        );
        await connection.commit();

        return res.status(200).json({
            message: "Your new email address has been verified and saved.",
            success: true,
            email: requestedEmail,
            emailVerified: true
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error("Email change verification rollback failed:", rollbackError);
            }
        }
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({ message: "This email address is already in use.", success: false });
        }
        console.error("Email change verification failed:", error);
        return res.status(500).json({ message: "Unable to verify your new email right now.", success: false });
    } finally {
        if (connection) {
            connection.release();
        }
    }
};

const Registration = async (req, res) => {
    const { firstname, lastname, email: submittedEmail, password, confirmPassword, currency, country, emailVerificationToken } = req.body || {};
    const email = typeof submittedEmail === "string" ? submittedEmail.trim() : "";
    const normalizedEmail = normalizeEmail(email);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        return res.status(400).json({ message: "Please enter a valid email address.", success: false });
    }
    if (!firstname || !lastname || !email || !password || !confirmPassword || !currency || !country) {
        return res.status(400).json({ message: "All fields are required", success: false });
    }
    if (password !== confirmPassword) {
        return res.status(400).json({ message: "Passwords do not match", success: false });
    }
    if (typeof emailVerificationToken !== "string" || !emailVerificationToken) {
        return res.status(403).json({ message: "Please verify your email address before creating an account.", success: false });
    }
    if (!process.env.JWT_SECRET) {
        console.error("JWT_SECRET is not configured.");
        return res.status(500).json({ message: "Unable to validate email verification right now.", success: false });
    }

    let verification;
    try {
        verification = jwt.verify(emailVerificationToken, process.env.JWT_SECRET);
    } catch (error) {
        return res.status(403).json({ message: "Email verification is invalid or has expired. Please verify your email again.", success: false });
    }
    if (verification.purpose !== "registration-email-verification" || verification.email !== normalizedEmail) {
        return res.status(403).json({ message: "Please verify the email address used for this account.", success: false });
    }

    let connection;
    try {
        await ensureRegistrationEmailCodeTable();
        await ensureUserEmailVerificationTable();
        connection = await db.promise().getConnection();
        await connection.beginTransaction();
        const [verifiedCodes] = await connection.query(
            `SELECT email FROM registration_email_codes
             WHERE email = ? AND verified_at IS NOT NULL
               AND verified_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 15 MINUTE)
             FOR UPDATE`,
            [normalizedEmail]
        );
        if (verifiedCodes.length === 0) {
            await connection.rollback();
            return res.status(403).json({ message: "Email verification is invalid or has expired. Please verify your email again.", success: false });
        }

        const [existingUsers] = await connection.query(
            "SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1",
            [normalizedEmail]
        );
        if (existingUsers.length > 0) {
            await connection.rollback();
            return res.status(409).json({ message: "User already exists with this email", success: false });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const [result] = await connection.query(
            "INSERT INTO users (firstname, lastname, email, password, currency, country) VALUES (?, ?, ?, ?, ?, ?)",
            [firstname, lastname, email, hashedPassword, currency, country]
        );
        await connection.query(
            `INSERT INTO user_email_verifications (user_id, email, verified_at)
             VALUES (?, ?, UTC_TIMESTAMP())
             ON DUPLICATE KEY UPDATE email = VALUES(email), verified_at = VALUES(verified_at)`,
            [result.insertId, normalizedEmail]
        );
        await connection.query(
            "DELETE FROM registration_email_codes WHERE email = ?",
            [normalizedEmail]
        );
        await connection.commit();
        connection.release();
        connection = null;

        const signupSync = await sendRegistrationWelcomeEmail({
            id: result.insertId,
            firstname,
            lastname,
            email,
            country
        });
        return res.status(200).json({
            message: signupSync.brevoContactAdded && signupSync.welcomeEmailSent
                ? "User registered successfully. A welcome email has been sent."
                : !signupSync.brevoContactAdded
                    ? "User registered successfully, but Brevo contact sync failed and the welcome email was not sent."
                    : "User registered successfully, but the welcome email could not be sent.",
            success: true,
            ...signupSync
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error("Registration transaction rollback failed:", rollbackError);
            }
        }
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({ message: "User already exists with this email", success: false });
        }
        console.error("Registration failed:", error);
        return res.status(500).json({ message: "Internal Server Error", success: false });
    } finally {
        if (connection) {
            connection.release();
        }
    }
};

const Login = async (req, res) => {
    if (!req.body) {
        return res.status(400).json({ message: "Request body is required", success: false });
    }

    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).json({ message: "Email and password are required", success: false });
    }

    try {
        await ensureUserEmailVerificationTable();
        db.query(
            `SELECT u.*,
                    CASE WHEN (u.google_id IS NOT NULL AND u.google_id <> '')
                              OR v.user_id IS NOT NULL THEN 1 ELSE 0 END AS email_verified
             FROM users u
             LEFT JOIN user_email_verifications v
               ON v.user_id = u.id AND v.email = LOWER(u.email)
             WHERE u.email = ?`,
            [email],
            async (err, results) => {
                if (err) {
                    return res.status(500).json({ message: "Database error", success: false });
                }

                if (results.length === 0) {
                    return res.status(401).json({ message: "Invalid email or password", success: false });
                }

                const user = results[0];

                const isPasswordValid = await bcrypt.compare(password, user.password);
                if (!isPasswordValid) {
                    return res.status(401).json({ message: "Invalid email or password", success: false });
                }

                const token = jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '3650d' });

                const userData = {
                    id: user.id,
                    firstname: user.firstname,
                    lastname: user.lastname,
                    email: user.email,
                    profile_url: user.profile_url,
                    created_at: user.created_at,
                    is_premium: user.is_premium,
                    currency: user.currency,
                    country: user.country,
                    language: user.language,
                    email_verified: user.email_verified
                };

                return res.status(200).json({ message: "Login successful", success: true, token, user: userData });
            }
        );
    } catch (error) {
        return res.status(500).json({ message: "Internal Server Error", success: false });
    }
};

const GetCurrentUser = async (req, res) => {
    try {
        await ensureUserEmailVerificationTable();
        db.query(
            `SELECT u.id, u.firstname, u.lastname, u.email, u.profile_url, u.created_at, u.google_id,
                    u.is_premium, u.currency, u.country, u.language,
                    CASE WHEN (u.google_id IS NOT NULL AND u.google_id <> '')
                              OR v.user_id IS NOT NULL THEN 1 ELSE 0 END AS email_verified
             FROM users u
             LEFT JOIN user_email_verifications v
               ON v.user_id = u.id AND v.email = LOWER(u.email)
             WHERE u.id = ? LIMIT 1`,
            [req.userId],
            (error, results) => {
                if (error) {
                    console.error("Could not load the current user profile:", error);
                    return res.status(500).json({ message: "Unable to load your profile.", success: false });
                }
                if (results.length === 0) {
                    return res.status(404).json({ message: "User not found.", success: false });
                }
                return res.status(200).json({ success: true, user: results[0] });
            }
        );
    } catch (error) {
        console.error("Could not load the current user profile:", error);
        return res.status(500).json({ message: "Unable to load your profile.", success: false });
    }
};

const GoogleLogin = async (req, res) => {
    const { idToken } = req.body;

    let payload;
    try {
        const ticket = await googleClient.verifyIdToken({
            idToken,
            audience: process.env.GOOGLE_WEB_CLIENT_ID
        });

        payload = ticket.getPayload();
    } catch (error) {
        return res.status(401).json({ message: 'Invalid Google token', success: false });
    }

    const { email, name, picture, sub: googleId } = payload || {};
    if (!email || !googleId || payload.email_verified !== true) {
        return res.status(401).json({ message: 'Google must verify this email address.', success: false });
    }

    try {
        const [results] = await db.promise().query(
            'SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1',
            [normalizeEmail(email)]
        );

        if (results.length > 0) {
            const user = results[0];
            if (user.google_id && user.google_id !== googleId) {
                return res.status(409).json({ message: 'This email is linked to a different Google account.', success: false });
            }

            if (!user.google_id) {
                await db.promise().query(
                    "UPDATE users SET google_id = ? WHERE id = ? AND (google_id IS NULL OR google_id = '')",
                    [googleId, user.id]
                );
            }

            const token = jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '3650d' });
            return res.status(200).json({
                message: 'Login successful',
                success: true,
                isNewUser: false,
                token,
                user: { ...user, google_id: googleId, email_verified: 1 }
            });
        }

        const [firstName, ...lastNameParts] = String(name || email.split('@')[0]).split(' ');
        const googleSignupToken = jwt.sign(
            { purpose: 'google-signup', email: normalizeEmail(email), googleId },
            process.env.JWT_SECRET,
            { expiresIn: '10m' }
        );
        return res.status(200).json({
            message: 'Google verified, password required',
            success: true,
            isNewUser: true,
            googleSignupToken,
            userData: {
                firstname: firstName,
                lastname: lastNameParts.join(' '),
                email,
                profile_url: picture,
                google_id: googleId,
                email_verified: 1,
                is_premium: false
            }
        });
    } catch (error) {
        console.error('Google sign-in failed:', error);
        return res.status(500).json({ message: 'Google sign-in failed', success: false });
    }
};

const RegisterGoogleUser = async (req, res) => {
    const { firstname, lastname, email, profile_url, google_id, googleSignupToken, currency, country } = req.body;
    let signupClaims;
    try {
        signupClaims = jwt.verify(googleSignupToken, process.env.JWT_SECRET);
    } catch (error) {
        return res.status(403).json({ message: 'Google signup verification is invalid or has expired.', success: false });
    }
    if (
        signupClaims.purpose !== 'google-signup'
        || signupClaims.email !== normalizeEmail(email)
        || signupClaims.googleId !== google_id
    ) {
        return res.status(403).json({ message: 'Google signup verification does not match this account.', success: false });
    }

    try {
        const generatedPassword = randomBytes(32).toString('hex');
        const hashedPassword = await bcrypt.hash(generatedPassword, 10);

        db.query(
            'INSERT INTO users (firstname, lastname, email, password, profile_url, google_id, currency, country) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [firstname, lastname, email, hashedPassword, profile_url, google_id, currency || 'USD', country || ''],
            async (err, result) => {
                if (err) {
                    return res.status(500).json({ message: 'Failed to create user', success: false });
                }

                const userId = result.insertId;
                const signupSync = await sendRegistrationWelcomeEmail({
                    id: userId,
                    firstname,
                    lastname,
                    email,
                    country: country || ''
                });
                const token = jwt.sign({ id: userId }, process.env.JWT_SECRET, { expiresIn: '3650d' });

                return res.status(201).json({
                    message: 'Account created successfully',
                    success: true,
                    token,
                    ...signupSync,
                    user: {
                        id: userId,
                        firstname,
                        lastname,
                        email,
                        profile_url,
                        google_id,
                        email_verified: 1,
                        currency: currency || 'USD',
                        country: country || ''
                    }
                });
            }
        );
    } catch (error) {
        return res.status(500).json({ message: 'Internal server error', success: false });
    }
};

const SetPassword = (req, res) => {
    const { userId, password } = req.body;

    if (!password) {
        return res.status(400).json({ message: "Password is required", success: false });
    }

    db.query("SELECT password FROM users WHERE id = ?", [userId], async (err, results) => {
        if (err) {
            return res.status(500).json({ message: "Database error", success: false });
        }

        if (results.length === 0) {
            return res.status(404).json({ message: "User not found", success: false });
        }

        try {
            const hashedPassword = await bcrypt.hash(password, 10);
            db.query("UPDATE users SET password = ?, WHERE id = ?", [hashedPassword, userId],
                (updateErr, updateResults) => {
                    if (updateErr) {
                        return res.status(500).json({ message: "Database error", success: false });
                    }

                    if (updateResults.affectedRows === 0) {
                        return res.status(404).json({ message: "User not found", success: false });
                    }

                    return res.status(200).json({ message: "Password updated successfully", success: true });
                }
            );
        } catch (error) {
            return res.status(500).json({ message: "Error processing password", success: false });
        }
    });
};

const UpdateProfile = async (req, res) => {
    const userId = req.userId;
    const { userId: requestedUserId, firstName, lastName, email, profileUrl } = req.body || {};

    if (!userId || (requestedUserId && String(requestedUserId) !== String(userId))) {
        return res.status(403).json({ message: "You can only update your own profile.", success: false });
    }

    const hasFirstName = typeof firstName === "string";
    const hasLastName = typeof lastName === "string";
    const hasProfileUrl = typeof profileUrl === "string";
    const hasEmail = email !== undefined && email !== null;

    if (!hasFirstName && !hasLastName && !hasProfileUrl && !hasEmail) {
        return res.status(400).json({ message: "At least one field is required", success: false });
    }

    try {
        const [users] = await db.promise().query(
            "SELECT firstname, lastname, email FROM users WHERE id = ? LIMIT 1",
            [userId]
        );
        if (users.length === 0) {
            return res.status(404).json({ message: "User not found", success: false });
        }

        if (hasEmail && normalizeEmail(email) !== normalizeEmail(users[0].email)) {
            return res.status(403).json({
                message: "Verify your new email address before saving the change.",
                success: false
            });
        }

        const fields = [];
        const values = [];

        if (hasFirstName) {
            fields.push("firstname = ?");
            values.push(firstName.trim());
        }
        if (hasLastName) {
            fields.push("lastname = ?");
            values.push(lastName.trim());
        }
        if (hasProfileUrl) {
            const updatedProfileUrl = profileUrl.trim();
            if (!updatedProfileUrl) {
                return res.status(400).json({ message: "Profile image path is required", success: false });
            }
            fields.push("profile_url = ?");
            values.push(updatedProfileUrl);
        }

        if (fields.length === 0) {
            return res.status(400).json({ message: "No editable profile field was provided", success: false });
        }

        values.push(userId);
        await db.promise().query(
            `UPDATE users SET ${fields.join(", ")} WHERE id = ?`,
            values
        );
        return res.status(200).json({ message: "Profile updated successfully", success: true });
    } catch (error) {
        console.error("Profile update failed:", error);
        return res.status(500).json({ message: "Internal server error", success: false });
    }
};

const UpdateSettings = (req, res) => {
    const { userId, currency, country, language, phone } = req.body;

    if (!userId) {
        return res.status(400).json({ message: "User ID is required", success: false });
    }

    if (!currency && !country && !language && !phone) {
        return res.status(400).json({ message: "At least one field is required", success: false });
    }

    const fields = [];
    const values = [];

    if (currency) {
        fields.push("currency = ?");
        values.push(currency);
    }
    if (country) {
        fields.push("country = ?");
        values.push(country);
    }
    if (language) {
        fields.push("language = ?");
        values.push(language);
    }
    if (phone) {
        fields.push("phone = ?");
        values.push(phone);
    }

    values.push(userId);

    db.query(`UPDATE users SET ${fields.join(", ")} WHERE id = ?`, values, async (err, results) => {
        if (err) {
            return res.status(500).json({ message: "Database error", success: false });
        }
        if (results.affectedRows === 0) {
            try {
                const [users] = await db.promise().query(
                    "SELECT id FROM users WHERE id = ? LIMIT 1",
                    [userId]
                );
                if (users.length === 0) {
                    return res.status(404).json({ message: "User not found", success: false });
                }
            } catch (error) {
                console.error("Could not verify the settings user:", error);
                return res.status(500).json({ message: "Database error", success: false });
            }
        }

        if (country) {
            try {
                const [users] = await db.promise().query(
                    "SELECT firstname, lastname, email, country FROM users WHERE id = ?",
                    [userId]
                );
                if (users.length === 0) {
                    return res.status(404).json({ message: "User not found", success: false });
                }
                const brevoContactSynced = await addBrevoUserContact(users[0]);
                return res.status(200).json({
                    message: brevoContactSynced
                        ? "Settings updated successfully"
                        : "Settings updated successfully, but the Brevo contact sync failed",
                    success: true,
                    brevoContactSynced
                });
            } catch (error) {
                console.error("Could not sync the updated country to Brevo:", error);
                return res.status(200).json({
                    message: "Settings updated successfully, but the Brevo contact sync failed",
                    success: true,
                    brevoContactSynced: false
                });
            }
        }

        return res.status(200).json({ message: "Settings updated successfully", success: true });
    });
};

const VerifyPassword = async (req, res) => {
    const { userId, password } = req.body;

    if (!userId || !password) {
        return res.status(400).json({ message: "UserId and password are required", success: false });
    }

    try {
        db.query("SELECT password FROM users WHERE id = ?", [userId], async (err, results) => {
            if (err) return res.status(500).json({ message: "Database error", success: false });
            if (results.length === 0) return res.status(404).json({ message: "User not found", success: false });

            const user = results[0];

            if (!user.password) {
                return res.status(400).json({ message: "No password set for this account", success: false });
            }

            const isMatch = await bcrypt.compare(password, user.password);
            if (!isMatch) {
                return res.status(401).json({ message: "Incorrect password", success: false });
            }

            return res.status(200).json({ message: "Password verified", success: true });
        });
    } catch (error) {
        return res.status(500).json({ message: "Internal server error", success: false });
    }
};

const ForgotPassword = async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ message: "Please enter a valid email address.", success: false });
    }

    try {
        await ensurePasswordResetTable();
        const [users] = await db.promise().query(
            "SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1",
            [email]
        );

        if (users.length === 0) {
            return res.status(200).json({
                message: `If an account exists for ${email}, a verification code is on its way.`,
                success: true
            });
        }

        const code = String(randomInt(100000, 1000000));
        const codeHash = await bcrypt.hash(code, 10);
        await db.promise().query(
            `INSERT INTO password_reset_codes (email, code_hash, expires_at, verified_at, attempts)
             VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 10 MINUTE), NULL, 0)
             ON DUPLICATE KEY UPDATE
                code_hash = VALUES(code_hash),
                expires_at = VALUES(expires_at),
                verified_at = NULL,
                attempts = 0`,
            [email, codeHash]
        );

        try {
            await sendPasswordResetEmail(email, code);
        } catch (mailError) {
            console.error("Brevo password reset email could not be sent:", mailError);
            await db.promise().query(
                "DELETE FROM password_reset_codes WHERE email = ? AND code_hash = ?",
                [email, codeHash]
            );
            throw mailError;
        }

        return res.status(200).json({
            message: `If an account exists for ${email}, a verification code is on its way.`,
            success: true
        });
    } catch (error) {
        console.log("Password reset request failed:", error);
        return res.status(500).json({ message: "We could not send a code right now. Please try again.", success: false });
    }
};

const VerifyPasswordResetCode = async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const { code } = req.body || {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(String(code || ""))) {
        return res.status(400).json({ message: "A valid email address and 6-digit code are required.", success: false });
    }

    if (!process.env.JWT_SECRET) {
        console.error("JWT_SECRET is not configured.");
        return res.status(500).json({ message: "Unable to verify the code right now.", success: false });
    }

    try {
        await ensurePasswordResetTable();
        const [records] = await db.promise().query(
            `SELECT code_hash FROM password_reset_codes
             WHERE email = ? AND expires_at > UTC_TIMESTAMP() AND attempts < 5`,
            [email]
        );

        if (records.length === 0 || !(await bcrypt.compare(String(code), records[0].code_hash))) {
            if (records.length > 0) {
                await db.promise().query(
                    "UPDATE password_reset_codes SET attempts = attempts + 1 WHERE email = ? AND attempts < 5",
                    [email]
                );
            }
            return res.status(400).json({ message: "The verification code is invalid or has expired.", success: false });
        }

        const [users] = await db.promise().query(
            "SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1",
            [email]
        );
        if (users.length === 0) {
            return res.status(400).json({ message: "The verification code is invalid or has expired.", success: false });
        }

        await db.promise().query(
            "UPDATE password_reset_codes SET verified_at = UTC_TIMESTAMP() WHERE email = ?",
            [email]
        );
        const resetToken = jwt.sign(
            { id: users[0].id, email, purpose: "password-reset" },
            process.env.JWT_SECRET,
            { expiresIn: "15m" }
        );

        return res.status(200).json({ message: "Verification code accepted.", success: true, resetToken });
    } catch (error) {
        console.log("Password reset code verification failed:", error);
        return res.status(500).json({ message: "Unable to verify the code right now.", success: false });
    }
};

const ResetPassword = async (req, res) => {
    const { resetToken, password } = req.body || {};
    if (typeof resetToken !== "string" || typeof password !== "string" || !password) {
        return res.status(400).json({ message: "A reset token and new password are required.", success: false });
    }

    if (!process.env.JWT_SECRET) {
        console.error("JWT_SECRET is not configured.");
        return res.status(500).json({ message: "Unable to reset the password right now.", success: false });
    }

    let reset;
    try {
        reset = jwt.verify(resetToken, process.env.JWT_SECRET);
    } catch (error) {
        return res.status(401).json({ message: "The password reset session is invalid or has expired.", success: false });
    }

    if (reset.purpose !== "password-reset" || !reset.id || !reset.email) {
        return res.status(401).json({ message: "The password reset session is invalid or has expired.", success: false });
    }

    let connection;
    try {
        await ensurePasswordResetTable();
        connection = await db.promise().getConnection();
        await connection.beginTransaction();

        const [records] = await connection.query(
            `SELECT email FROM password_reset_codes
             WHERE email = ? AND verified_at IS NOT NULL AND expires_at > UTC_TIMESTAMP()
             FOR UPDATE`,
            [reset.email]
        );
        if (records.length === 0) {
            await connection.rollback();
            return res.status(401).json({ message: "The password reset session is invalid or has expired.", success: false });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const [updatedUser] = await connection.query(
            "UPDATE users SET password = ? WHERE id = ?",
            [hashedPassword, reset.id]
        );
        if (updatedUser.affectedRows === 0) {
            await connection.rollback();
            return res.status(404).json({ message: "User not found.", success: false });
        }

        await connection.query("DELETE FROM password_reset_codes WHERE email = ?", [reset.email]);
        await connection.commit();
        return res.status(200).json({ message: "Password reset successfully.", success: true });
    } catch (error) {
        console.log("Password reset failed:", error);
        if (connection) {
            await connection.rollback();
        }
        console.log("Password reset failed:", error);
        return res.status(500).json({ message: "Unable to reset the password right now.", success: false });
    } finally {
        if (connection) {
            connection.release();
        }
    }
};

const DeleteAccount = (req, res) => {
    const { userId } = req.body;

    if (!userId) {
        return res.status(400).json({ message: "User ID is required", success: false });
    }

    try {
        db.query("SELECT id FROM users WHERE id = ?", [userId], (checkErr, checkResults) => {
            if (checkErr) {
                return res.status(500).json({ message: "Database error", success: false });
            }

            if (checkResults.length === 0) {
                return res.status(404).json({ message: "User not found", success: false });
            }

            db.query("DELETE FROM owed WHERE user_id = ?", [userId], (owedErr) => {
                if (owedErr) {
                    return res.status(500).json({ message: "Failed to delete owed data", success: false });
                }

                db.query("DELETE FROM loaned WHERE user_id = ?", [userId], (loanedErr) => {
                    if (loanedErr) {
                        return res.status(500).json({ message: "Failed to delete loaned data", success: false });
                    }

                    db.query("DELETE FROM users WHERE id = ?", [userId], (deleteErr, deleteResults) => {
                        if (deleteErr) {
                            return res.status(500).json({ message: "Failed to delete account", success: false });
                        }

                        return res.status(200).json({
                            message: "Account and related data deleted successfully", success: true
                        });
                    });
                });
            });
        });
    } catch (error) {
        return res.status(500).json({ message: "Internal server error", success: false });
    };
};

const UpdatePremiumStatus = (req, res) => {
    const { userId, isPremium } = req.body;

    if (!userId) {
        return res.status(400).json({ success: false, message: "User id required" });
    }

    try {
        db.query("UPDATE users SET is_premium=? WHERE id=?", [isPremium ? 1 : 0, userId], (err, result) => {
            if (err) {
                return res.status(500).json({ success: false, message: "Database error" });
            }

            return res.status(200).json({ success: true, message: "Premium updated" });
        });
    } catch (error) {
        return res.status(200).json({ success: true, message: "Internal server error" });
    }
}

export {
    Registration, Login, GetCurrentUser, GoogleLogin, RegisterGoogleUser, SetPassword, UpdateProfile, UpdateSettings, VerifyPassword,
    ForgotPassword, VerifyPasswordResetCode, ResetPassword, RequestRegistrationEmailCode, VerifyRegistrationEmailCode,
    RequestAccountEmailCode, VerifyAccountEmailCode, RequestAccountEmailChangeCode, VerifyAccountEmailChangeCode,
    DeleteAccount, UpdatePremiumStatus
};