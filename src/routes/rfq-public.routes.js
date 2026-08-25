/**
 * Route CONG KHAI (khong dang nhap) phuc vu trang quote.html cua NCC.
 *
 * Tach ra tu server.js (ban goc 4520 dong) ngay 15/08/2026.
 * Noi dung ham giu nguyen 100%, chi them phan require/exports o dau va cuoi file.
 */


const express = require("express");
const { PAYMENT_TERMS } = require("../config/payment-terms");
const { MIN_MONEY_VND } = require("../config/org");
const { daysUntilDeadline, formatDeadlineVi } = require("../lib/html");
const { extractSapErrorMessage, odataEscape, sapFetchCsrfToken, sapWrite } = require("../lib/sap-client");
const { sapDateOnly, sapTimestamp, sapTsToIso } = require("../lib/sap-format");
const { notifyPurchasingNewQuote } = require("../services/notify.service");
const { verifyRfqPortalToken } = require("../services/rfq-portal.service");
const { maskEmail, sameEmail, verifyGoogleIdToken } = require("../lib/google-auth");
const { formatLinePrices, itemsOfRfq, loadRfqContext, normalizeLineNo, prLabelOf, parseLinePrices, promoteRfqAfterQuotation } = require("../services/rfq.service");
const { fetchAllVendorsFromSAP } = require("../services/vendor.service");

const router = express.Router();


// ════════════════════════════════════════════════════════════════════════════
// XAC THUC NGUOI NOP BAO GIA (23/08/2026)
//
// Truoc day link portal la loai "ai cam cung dung duoc": token HMAC chan duoc
// viec doan/che link va viec nhay sang RFQ cua NCC khac, nhung KHONG chan duoc
// nguoi thu ba cam link (vi du NCC forward mail di). Ten nguoi gui con la o
// nhap tu do — go gi vao cung duoc, he thong khong kiem chung.
//
// Nay: van giu token HMAC lam lop 1 (chan doan link), them lop 2 la dang nhap
// Google va DOI CHIEU email voi email cua chinh NCC do trong du lieu SAP. Chi
// khi hai email trung nhau moi ghi duoc bao gia. Ai cam link ma khong dang nhap
// duoc hop thu cua NCC thi doc duoc noi dung moi thau, nhung khong nop duoc.
//
// Email doi chieu lay tu ZG1_QUOTATION-VENDOR_EMAIL (anh chup luc tao RFQ —
// dung dia chi da gui thu moi toi), rong thi lay live tu VendorSet. TUYET DOI
// khong lay tu bat cu thu gi nguoi nop go vao.
// ════════════════════════════════════════════════════════════════════════════

/** Email chinh chu cua NCC trong 1 RFQ. Tra "" neu ca hai nguon deu trong. */
async function vendorEmailOf(quotation) {
	const snapshot = String((quotation && quotation.VendorEmail) || "").trim();
	if (snapshot) { return snapshot; }
	try {
		const all = await fetchAllVendorsFromSAP();
		const found = all.find((v) => String(v.VendorNo) === String(quotation.VendorNo));
		return String((found && (found.Email || found.VendorEmail)) || "").trim();
	} catch (error) {
		console.error("[portal] Khong doc duoc VendorSet de lay email NCC:", extractSapErrorMessage(error));
		return "";
	}
}

/**
 * Kiem tra nguoi dang thao tac co dung la chu hop thu cua NCC khong.
 * @returns {Promise<{ok:true, email:string, name:string} | {ok:false, status:number, message:string}>}
 */
async function authenticateVendor(credential, quotation) {
	const vendorEmail = await vendorEmailOf(quotation);
	if (!vendorEmail) {
		// Khong co email trong du lieu thi khong the doi chieu voi cai gi. Chan lai
		// va bao Purchasing bo sung — de lot qua la mat luon y nghia cua lop nay.
		return {
			ok: false, status: 409,
			message: "Hệ thống chưa có email của Quý công ty nên chưa xác thực được người gửi. "
				+ "Vui lòng liên hệ Phòng Mua sắm QDAVY để bổ sung."
		};
	}

	const verified = await verifyGoogleIdToken(credential);
	if (!verified.ok) {
		return { ok: false, status: verified.status, message: verified.message };
	}
	if (!sameEmail(verified.email, vendorEmail)) {
		return {
			ok: false, status: 403,
			message: "Tài khoản " + verified.email + " không phải email nhận thư mời báo giá của yêu cầu này. "
				+ "Vui lòng đăng nhập bằng đúng hộp thư đã nhận thư mời (" + maskEmail(vendorEmail) + ")."
		};
	}
	return { ok: true, email: verified.email, name: verified.name };
}


// ── ROUTE CONG KHAI (KHONG DANG NHAP) — chi phuc vu trang quote.html ────────
// Bao mat: moi request bat buoc co token dung cho dung cap (RfqId, VendorNo).
// Tra ve DUY NHAT nhung gi NCC duoc phep thay: ma RFQ, han nop, mo ta + so
// luong vat tu. TUYET DOI khong tra EstimatedValue/TotalValue (ngan sach noi
// bo), khong tra danh sach NCC khac, khong tra bao gia cua NCC khac.

/** Doc du lieu de hien trang portal. */
router.get("/api/public/rfq/quote", async (req, res) => {
	const rfqId = String(req.query.rfq || "").trim();
	const vendorNo = String(req.query.v || "").trim();
	const token = String(req.query.t || "").trim();

	if (!rfqId || !vendorNo || !token) {
		return res.status(400).json({ success: false, message: "Đường dẫn không hợp lệ (thiếu tham số)." });
	}
	if (!verifyRfqPortalToken(rfqId, vendorNo, token)) {
		return res.status(403).json({ success: false, message: "Đường dẫn không hợp lệ hoặc đã hết hiệu lực. Vui lòng liên hệ Phòng Mua sắm." });
	}
	if (!process.env.SAP_HOST) {
		return res.status(503).json({ success: false, message: "Hệ thống đang bảo trì, vui lòng thử lại sau." });
	}

	try {
		const ctx = await loadRfqContext(rfqId);
		if (!ctx) {
			return res.status(404).json({ success: false, message: "Không tìm thấy yêu cầu báo giá này." });
		}
		const mine = ctx.quotations.find((q) => String(q.VendorNo) === vendorNo);
		if (!mine) {
			return res.status(404).json({ success: false, message: "Quý công ty không nằm trong danh sách được mời báo giá của yêu cầu này." });
		}

		const daysLeft = daysUntilDeadline(ctx.rfq.Deadline);
		return res.json({
			success: true,
			rfqId: rfqId,
			prLabel: prLabelOf(ctx.rfq, ctx.pr),
			rfqStatus: ctx.rfq.Status,
			deadline: ctx.rfq.Deadline || "",
			deadlineText: ctx.rfq.Deadline ? formatDeadlineVi(ctx.rfq.Deadline) : "",
			daysLeft: daysLeft,
			overdue: daysLeft != null && daysLeft < 0,
			// Da chot NCC thi khoa form — nhan xong roi ma con cho nhap tiep la lam
			// nguoi ta mat cong vo ich.
			closed: ctx.rfq.Status === "AWARDED",
			awardedToMe: ctx.rfq.Status === "AWARDED" && String(ctx.rfq.AwardedVendor || "") === vendorNo,
			vendor: { VendorNo: mine.VendorNo, VendorName: mine.VendorName || "" },
			// Chi tra dia chi DA CHE. Nguoi nhan dung thu moi thi nhin la nhan ra
			// hop thu cua minh; nguoi duoc forward link thi khong doc duoc dia chi.
			vendorEmailMasked: maskEmail(await vendorEmailOf(mine)),
			// Chi mo ta + so luong. Khong co gia tri uoc tinh.
			// itemsOfRfq: chi tra ve nhung dong THUOC RFQ NAY (ZG1_RFQ-ITEM_LINES).
			// 1 PR nhieu dong gio co the tach thanh nhieu RFQ gui cho nhung nhom NCC
			// khac nhau — NCC ban ban ghe khong duoc nhin thay dong switch Cisco, vua
			// vi khong lien quan vua vi do la thong tin mua sam cua NCC khac.
			// ItemLines rong (RFQ tao truoc 16/08/2026) = tra ve tat ca, y nhu cu.
			items: itemsOfRfq(ctx.rfq, (ctx.pr && ctx.pr.items) || []).map(function (it) {
				return {
					LineNo: it.LineNo,
					Description: it.Description || "",
					MaterialNo: it.MaterialNo || "",
					Quantity: it.Quantity || 0,
					UoM: it.UoM || ""
				};
			}),
			paymentTerms: PAYMENT_TERMS,
			currency: ctx.rfq.Currency || "VND",
			// Da nop roi thi do lai de NCC sua/xac nhan, khong bat go lai tu dau.
			submitted: mine.QuoteStatus === "RECEIVED" || mine.QuoteStatus === "AWARDED",
			current: (mine.QuoteStatus === "RECEIVED" || mine.QuoteStatus === "AWARDED") ? {
				quotedPrice: Number(mine.QuotedPrice) || 0,
				// Don gia tung dong lan nop truoc ({"00001": 1200000, ...}) — rong voi
				// bao gia cu chi co mot tong.
				linePrices: parseLinePrices(mine.LinePrices),
				leadTimeDays: Number(mine.LeadTimeDays) || 0,
				paymentTerms: mine.PaymentTerms || "",
				warrantyMonths: Number(mine.WarrantyMonths) || 0,
				legalDocsOk: mine.LegalDocsOk === "X",
				enteredAt: sapTsToIso(mine.EnteredAt, 0)
			} : null
		});
	} catch (error) {
		console.error("[GET /api/public/rfq/quote] THAT BAI:", extractSapErrorMessage(error));
		return res.status(502).json({ success: false, message: "Không đọc được yêu cầu báo giá. Vui lòng thử lại sau ít phút." });
	}
});

/**
 * NCC dang nhap Google de mo form. Goi truoc khi nhap lieu.
 *
 * Route nay KHONG ghi gi vao SAP — chi tra loi cau hoi "tai khoan nay co phai
 * chu hop thu cua NCC khong". Ket qua o day KHONG duoc coi la giay thong hanh:
 * luc bam gui, POST /api/public/rfq/quote van xac thuc lai tu dau, vi trinh
 * duyet co the bi sua de bo qua buoc nay.
 */
router.post("/api/public/rfq/verify-vendor", async (req, res) => {
	const body = req.body || {};
	const rfqId = String(body.rfq || "").trim();
	const vendorNo = String(body.v || "").trim();
	const token = String(body.t || "").trim();

	if (!rfqId || !vendorNo || !verifyRfqPortalToken(rfqId, vendorNo, token)) {
		return res.status(403).json({ success: false, message: "Đường dẫn không hợp lệ hoặc đã hết hiệu lực." });
	}
	if (!process.env.SAP_HOST) {
		return res.status(503).json({ success: false, message: "Hệ thống đang bảo trì, vui lòng thử lại sau." });
	}

	let ctx = null;
	try {
		ctx = await loadRfqContext(rfqId);
	} catch (error) {
		console.error("[POST /api/public/rfq/verify-vendor] Doc RFQ that bai:", extractSapErrorMessage(error));
		return res.status(502).json({ success: false, message: "Không đọc được yêu cầu báo giá. Vui lòng thử lại sau ít phút." });
	}
	if (!ctx) {
		return res.status(404).json({ success: false, message: "Không tìm thấy yêu cầu báo giá này." });
	}
	const mine = ctx.quotations.find((q) => String(q.VendorNo) === vendorNo);
	if (!mine) {
		return res.status(404).json({ success: false, message: "Quý công ty không nằm trong danh sách được mời báo giá của yêu cầu này." });
	}

	const auth = await authenticateVendor(body.credential, mine);
	if (!auth.ok) {
		return res.status(auth.status).json({ success: false, message: auth.message });
	}
	return res.json({ success: true, email: auth.email, name: auth.name });
});

/** NCC bam "Gửi báo giá" tren portal. */
router.post("/api/public/rfq/quote", async (req, res) => {
	const body = req.body || {};
	const rfqId = String(body.rfq || "").trim();
	const vendorNo = String(body.v || "").trim();
	const token = String(body.t || "").trim();

	if (!rfqId || !vendorNo || !verifyRfqPortalToken(rfqId, vendorNo, token)) {
		return res.status(403).json({ success: false, message: "Đường dẫn không hợp lệ hoặc đã hết hiệu lực." });
	}
	if (!process.env.SAP_HOST) {
		return res.status(503).json({ success: false, message: "Hệ thống đang bảo trì, vui lòng thử lại sau." });
	}

	// 25/08/2026: gia duoc kiem SAU khi doc duoc danh sach dong cua RFQ (xem khoi
	// "GIA BAO" ben duoi) — vi tong bay gio do SERVER tu cong tu don gia tung dong,
	// khong tin con so client cong san.
	// Ma dieu khoan phai nam trong danh muc — khong nhan chuoi tu do tu ben ngoai
	// (day la du lieu cong khai, ai cung POST duoc neu co link).
	const termCode = String(body.paymentTerms || "").trim().toUpperCase();
	if (termCode && !PAYMENT_TERMS.some((t) => t.code === termCode)) {
		return res.status(400).json({ success: false, message: "Điều khoản thanh toán không hợp lệ." });
	}

	// Tach lam 3 giai doan, moi giai doan mot try RIENG. Truoc day ca 3 viec (doc
	// RFQ, ghi bao gia, cap nhat trang thai + gui mail) nam chung 1 try nen bat cu
	// loi nao cung tra ve dung 1 cau "Khong luu duoc bao gia" — NCC gui lai lan 2
	// vo ich, con Purchasing thi khong biet loi that nam o dau (bug 16/08). Nay:
	//   B1 doc RFQ loi     -> "Khong doc duoc yeu cau bao gia"
	//   B2 ghi bao gia loi -> "Khong luu duoc bao gia" (dung nghia den)
	//   B3 loi             -> bao gia DA LUU, tuyet doi khong bao that bai nua
	// Them &debug=1 vao link portal -> tra kem `detail` = message that tu SAP.
	// NCC binh thuong khong bao gio thay chuoi ky thuat do.
	const wantDetail = String(body.debug || req.query.debug || "") === "1";
	const failStage = function (status, stage, message, error) {
		const detail = extractSapErrorMessage(error);
		console.error(`[POST /api/public/rfq/quote] ${stage} THAT BAI (rfq=${rfqId}, vendor=${vendorNo}):`, detail);
		const payload = { success: false, stage: stage, message: message };
		if (wantDetail) { payload.detail = detail; }
		return res.status(status).json(payload);
	};

	// ── B1: doc RFQ + danh sach NCC duoc moi ────────────────────────────────
	let session = null;
	let ctx = null;
	try {
		// Lay 1 CSRF token dung chung cho ca request. Truoc day moi lan sapWrite
		// lai tu di lay token moi (them 1 vong GET len SAP); 1 request portal co
		// toi 3-4 lan ghi -> that thoat vai giay vo ich tren serverless.
		session = await sapFetchCsrfToken();
		ctx = await loadRfqContext(rfqId);
	} catch (error) {
		return failStage(502, "B1-DOC-RFQ", "Không đọc được yêu cầu báo giá. Vui lòng thử lại sau ít phút.", error);
	}

	if (!ctx) {
		return res.status(404).json({ success: false, message: "Không tìm thấy yêu cầu báo giá này." });
	}
	const mine = ctx.quotations.find((q) => String(q.VendorNo) === vendorNo);
	if (!mine) {
		return res.status(404).json({ success: false, message: "Quý công ty không nằm trong danh sách được mời báo giá của yêu cầu này." });
	}
	if (ctx.rfq.Status === "AWARDED") {
		return res.status(409).json({ success: false, message: "Yêu cầu báo giá này đã kết thúc (đã chọn được nhà cung cấp)." });
	}

	// XAC THUC LAI TU DAU — khong tin ket qua cua /verify-vendor. Trinh duyet la
	// moi truong nguoi dung kiem soat: co the sua JS de bo qua man dang nhap roi
	// POST thang vao day. Chot nay moi la chot that.
	// Dat TRUOC moi lenh ghi: khong xac thuc duoc thi khong duoc dong vao SAP.
	const auth = await authenticateVendor(body.credential, mine);
	if (!auth.ok) {
		return res.status(auth.status).json({ success: false, message: auth.message });
	}

	const daysLeft = daysUntilDeadline(ctx.rfq.Deadline);
	const late = daysLeft != null && daysLeft < 0;

	// ── GIA BAO (25/08/2026): DON GIA TUNG DONG, server tu cong tong ───────
	//
	// body.linePrices = { "00001": 1200000, ... } — don gia 1 DON VI tung dong.
	// Tong = SUM(don gia x so luong dong do) tinh TAI DAY, khong nhan tong tu
	// client (client chi hien cho NCC xem). Moi dong cua RFQ deu phai co gia,
	// khong duoc gui gia cho dong khong thuoc RFQ nay.
	//
	// Van nhan body.quotedPrice (mot tong) cho tuong thich nguoc — khi do
	// LinePrices ghi RONG de xoa gia dong cu neu day la lan bao lai.
	const rfqItems = itemsOfRfq(ctx.rfq, (ctx.pr && ctx.pr.items) || []);
	const rawLines = body.linePrices;
	let price;
	let linePricesStr = "";

	if (rawLines && typeof rawLines === "object" && !Array.isArray(rawLines)) {
		if (rfqItems.length === 0) {
			// Khong doc duoc PR goc thi khong biet so luong de cong tong — bao thu lai
			// thay vi doan bua.
			return res.status(502).json({
				success: false,
				message: "Không đọc được danh sách hàng hóa của yêu cầu báo giá. Vui lòng thử lại sau ít phút."
			});
		}

		// Chuan hoa khoa cua client ve 5 ky tu ("1" -> "00001") roi doi chieu.
		const given = {};
		Object.keys(rawLines).forEach(function (k) {
			given[normalizeLineNo(k)] = Number(rawLines[k]);
		});

		const priced = {};
		let total = 0;
		for (let i = 0; i < rfqItems.length; i++) {
			const it = rfqItems[i];
			const key = normalizeLineNo(it.LineNo);
			const unit = given[key];
			if (!isFinite(unit) || unit < MIN_MONEY_VND) {
				return res.status(400).json({
					success: false,
					message: "Dòng " + (i + 1) + " (" + (it.Description || key) + "): đơn giá phải từ "
						+ MIN_MONEY_VND.toLocaleString("vi-VN") + " VND trở lên."
				});
			}
			priced[key] = Math.round(unit);
			total += Math.round(unit) * (Number(it.Quantity) || 0);
		}
		const validKeys = Object.keys(priced);
		const strayKey = Object.keys(given).find(function (k) { return validKeys.indexOf(k) === -1; });
		if (strayKey) {
			return res.status(400).json({
				success: false,
				message: "Dòng " + strayKey + " không thuộc yêu cầu báo giá này."
			});
		}

		price = total;
		linePricesStr = formatLinePrices(priced);
	} else {
		price = Number(body.quotedPrice);
	}

	if (!isFinite(price) || price < MIN_MONEY_VND) {
		return res.status(400).json({
			success: false,
			message: "Tổng giá báo phải từ " + MIN_MONEY_VND.toLocaleString("vi-VN") + " VND trở lên."
		});
	}

	// SourceNote/EnteredBy la field CHAR do dai co han tren ZG1_QUOTATION —
	// cat ngan chu dong o day, vi ABAP cat cut am tham khong bao loi (da dinh
	// 1 lan voi ZPR_DRAFT-RFQID CHAR10, xem CLAUDE.md).
	//
	// 23/08/2026: dau vet ghi xuong SAP lay tu EMAIL DA XAC THUC (auth.email),
	// khong con lay o "Người gửi báo giá" nguoi nop tu go. Truoc day dong nay la
	// loi tu khai — go ten ai vao cung duoc — nen khong dung lam bang chung duoc.
	const contactName = auth.name || String(body.contactName || "").trim();
	const sourceNote = ("NCC nộp qua Portal " + sapDateOnly() + " — " + contactName
		+ " <" + auth.email + "> đã xác thực"
		+ (late ? " [NỘP SAU HẠN]" : "")).slice(0, 100);

	// ── B2: ghi bao gia — viec DUY NHAT ma NCC quan tam ─────────────────────
	// LinePrices LUON duoc gui (ke ca chuoi rong): bao lai bang mot tong sau khi
	// da tung bao tung dong thi gia dong cu phai bi xoa, khong duoc de PO doc
	// phai gia dong khong con khop tong.
	const quotePayload = {
		QuotedPrice: String(price),
		Currency: ctx.rfq.Currency || "VND",
		LeadTimeDays: Number(body.leadTimeDays) || 0,
		PaymentTerms: termCode,
		WarrantyMonths: Number(body.warrantyMonths) || 0,
		LegalDocsOk: body.legalDocsOk ? "X" : "",
		QuoteStatus: "RECEIVED",
		EnteredBy: auth.email.slice(0, 40),
		EnteredAt: sapTimestamp(),
		SourceNote: sourceNote,
		LinePrices: linePricesStr.slice(0, 255)
	};
	try {
		try {
			await sapWrite(
				"MERGE",
				`QuotationSet(RfqId='${odataEscape(rfqId)}',VendorNo='${odataEscape(vendorNo)}')`,
				quotePayload,
				session
			);
		} catch (firstError) {
			// ZG1_QUOTATION chua co cot LINE_PRICES (chua lam phan SAP — xem
			// HUONG_DAN_SAP_LINE_PRICES.md): gui lai khong kem field do. Bao gia van
			// luu duoc voi dung TONG; chi phan chi tiet tung dong la chua luu.
			const msg = String(extractSapErrorMessage(firstError) || "");
			if (!/LinePrices/i.test(msg)) { throw firstError; }
			console.error("[POST /api/public/rfq/quote] ZG1_QUOTATION chua co LINE_PRICES — luu bao gia khong kem gia tung dong.");
			const retryPayload = Object.assign({}, quotePayload);
			delete retryPayload.LinePrices;
			await sapWrite(
				"MERGE",
				`QuotationSet(RfqId='${odataEscape(rfqId)}',VendorNo='${odataEscape(vendorNo)}')`,
				retryPayload,
				session
			);
		}
	} catch (error) {
		return failStage(502, "B2-GHI-BAO-GIA", "Không lưu được báo giá. Vui lòng thử lại hoặc gửi email cho Phòng Mua sắm.", error);
	}

	// ── B3: hau ky — TU DAY TRO DI bao gia da nam tren SAP roi ──────────────
	// Hong o day chi lam trang thai RFQ/PR cham cap nhat (Purchasing sua tay
	// duoc), khong duoc phep bao NCC la "khong luu duoc" nua.
	try {
		await promoteRfqAfterQuotation(rfqId, session);
	} catch (error) {
		console.error("[POST /api/public/rfq/quote] B3-CAP-NHAT-TRANG-THAI that bai (bao gia VAN DA LUU):",
			extractSapErrorMessage(error));
	}

	try {
		await notifyPurchasingNewQuote(rfqId, prLabelOf(ctx.rfq, ctx.pr), {
			VendorNo: vendorNo,
			VendorName: mine.VendorName,
			QuotedPrice: price,
			Currency: ctx.rfq.Currency || "VND"
		});
	} catch (notifyError) {
		console.error("[POST /api/public/rfq/quote] Bao cho Purchasing that bai:", notifyError.message);
	}

	return res.json({ success: true, late: late });
});
module.exports = router;
