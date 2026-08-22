/**
 * Xac minh Google ID token.
 *
 * Tach ra 23/08/2026 khi portal bao gia cua NCC cung can xac minh danh tinh —
 * truoc do khoi lenh nay chi nam trong auth.routes.js. Hai noi dung chung MOT
 * ham de sau nay siet them (vi du kiem `iss`, kiem han token) thi ca hai duong
 * cung duoc siet, khong lech nhau.
 *
 * Van goi endpoint tokeninfo cua Google thay vi them thu vien google-auth-library:
 * tren Vercel tung dinh loi bundling voi nodemailer, nen han che them phu thuoc.
 * Google da ky so ID token va tu kiem chu ky o endpoint nay.
 */


const axios = require("axios");


/**
 * @returns {Promise<{ok: true, email: string, name: string, picture: string|null}
 *                  | {ok: false, status: number, message: string}>}
 * KHONG nem exception — tra ve object de nguoi goi tu quyet dinh cau bao loi
 * cho dung ngu canh (dang nhap nhan vien vs. NCC nop bao gia).
 */
async function verifyGoogleIdToken(credential) {
	if (!credential) {
		return { ok: false, status: 400, message: "Thieu Google ID token." };
	}
	if (!process.env.GOOGLE_CLIENT_ID) {
		return { ok: false, status: 503, message: "Dang nhap Google chua duoc cau hinh (thieu GOOGLE_CLIENT_ID)." };
	}

	let payload;
	try {
		const verifyResp = await axios.get(
			"https://oauth2.googleapis.com/tokeninfo",
			{ params: { id_token: credential }, timeout: 8000 }
		);
		payload = verifyResp.data;
	} catch (error) {
		console.error("[google-auth] Token khong hop le/het han:", error.message);
		return { ok: false, status: 401, message: "Phien dang nhap Google khong hop le hoac da het han, vui long thu lai." };
	}

	// aud = token nay duoc cap CHO ung dung nao. Thieu buoc nay thi mot token
	// Google hop le cua ung dung BAT KY cung dung duoc o day.
	if (payload.aud !== process.env.GOOGLE_CLIENT_ID) {
		console.error("[google-auth] Sai audience — token khong phai cap cho app nay.");
		return { ok: false, status: 401, message: "Token khong hop le." };
	}
	if (payload.email_verified !== "true" && payload.email_verified !== true) {
		return { ok: false, status: 401, message: "Email Google chua duoc xac minh." };
	}

	return {
		ok: true,
		email: String(payload.email || "").trim(),
		name: String(payload.name || "").trim(),
		picture: payload.picture || null
	};
}

/** So sanh email khong phan biet hoa thuong / khoang trang thua. */
function sameEmail(a, b) {
	const x = String(a || "").trim().toLowerCase();
	const y = String(b || "").trim().toLowerCase();
	return !!x && x === y;
}

/** "phaman832004@gmail.com" -> "ph***04@gmail.com" — du de nhan ra, khong lo ca dia chi. */
function maskEmail(email) {
	const s = String(email || "").trim();
	const at = s.indexOf("@");
	if (at < 1) { return ""; }
	const name = s.slice(0, at);
	const domain = s.slice(at);
	if (name.length <= 4) { return name.slice(0, 1) + "***" + domain; }
	return name.slice(0, 2) + "***" + name.slice(-2) + domain;
}
module.exports = {
	maskEmail,
	sameEmail,
	verifyGoogleIdToken,
};
