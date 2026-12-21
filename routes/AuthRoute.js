import express from 'express';
import { authenticateToken } from '../middlewares/VerifyToken.js';
import {
    DeleteAccount, ForgotPassword, GetCurrentUser, GoogleLogin, Login, RegisterGoogleUser, Registration, ResetPassword, SetPassword,
    RequestAccountEmailChangeCode, RequestAccountEmailCode, RequestRegistrationEmailCode, /* UpdatePremiumStatus, */ UpdateProfile, UpdateSettings,
    VerifyAccountEmailChangeCode, VerifyAccountEmailCode,
    VerifyPassword, VerifyPasswordResetCode, VerifyRegistrationEmailCode
} from '../controllers/AuthController.js';

const AuthRoute = express.Router();

AuthRoute.post("/register", Registration);
AuthRoute.post("/request-registration-code", RequestRegistrationEmailCode);
AuthRoute.post("/verify-registration-code", VerifyRegistrationEmailCode);
AuthRoute.post("/request-account-email-code", authenticateToken, RequestAccountEmailCode);
AuthRoute.post("/verify-account-email-code", authenticateToken, VerifyAccountEmailCode);
AuthRoute.post("/request-account-email-change-code", authenticateToken, RequestAccountEmailChangeCode);
AuthRoute.post("/verify-account-email-change-code", authenticateToken, VerifyAccountEmailChangeCode);
AuthRoute.post("/login", Login);
AuthRoute.get("/me", authenticateToken, GetCurrentUser);
AuthRoute.post("/forgot-password", ForgotPassword);
AuthRoute.post("/verify-reset-code", VerifyPasswordResetCode);
AuthRoute.post("/reset-password", ResetPassword);
AuthRoute.post("/google-login", GoogleLogin);
AuthRoute.post("/google-register", RegisterGoogleUser);
AuthRoute.post("/set-password", SetPassword);
AuthRoute.put("/update-settings", UpdateSettings);
AuthRoute.put("/update-profile", authenticateToken, UpdateProfile);
AuthRoute.put("/update-password", SetPassword);
AuthRoute.post("/verify-password", VerifyPassword);
AuthRoute.delete("/delete-account", DeleteAccount);
// AuthRoute.put("/update-premium", UpdatePremiumStatus);

export default AuthRoute;