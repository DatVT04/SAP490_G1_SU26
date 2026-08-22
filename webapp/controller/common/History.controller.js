sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/model/json/JSONModel",
	"sap/ui/model/Filter",
	"sap/ui/model/FilterOperator",
	"sap/ui/core/format/NumberFormat",
	"sap/m/MessageBox",
	"com/qdavy/procurement/model/Config"
], function (Controller, JSONModel, Filter, FilterOperator, NumberFormat, MessageBox, Config) {
	"use strict";

	var BACKEND = Config.BACKEND;
	var oMoneyFormat = NumberFormat.getFloatInstance({
		groupingEnabled: true,
		groupingSeparator: ".",
		decimalSeparator: ",",
		maxFractionDigits: 0
	});

	var VN_CC = {
		"CCOPS": "Phòng Vận hành",
		"CCBUS": "Phòng Kinh doanh",
		"CCFIN": "Phòng Tài chính",
		"CCHR": "Phòng Nhân sự",
		"CCIT": "Phòng CNTT",
		"CCADM": "Phòng Hành chính",
		"CCPUR": "Phòng Mua sắm",
		"CCTECH": "Phòng Công nghệ",
		"CCTEC": "Phòng Công nghệ"
	};

	return Controller.extend("com.qdavy.procurement.controller.common.History", {

		onInit: function () {
			this._ccToIOs = {};
			this._ioToCC = {};

			this.getView().setModel(new JSONModel({
				pageTitle: "Lịch sử đề nghị",
				pendingTitle: "Đang chờ xử lý",
				historyTitle: "Lịch sử đã xử lý",
				pendingCountText: "0",
				historyCountText: "0",
				showPending: false,
				pending: [],
				history: [],
				busy: false
			}), "hist");

			this._loadCcIoMaps();

			this.getOwnerComponent().getRouter()
				.getRoute("history")
				.attachPatternMatched(this._onRouteMatched, this);
		},

		_onRouteMatched: function () {
			// 21/08/2026: ACC khong con man nao tren app (lam viec trong SAP GUI).
			// Chan ca duong go thang #/history tren thanh dia chi, khong chi an tile.
			var sRole = String(this.getOwnerComponent().getModel("user").getProperty("/role") || "").toUpperCase();
			if (sRole === "ACC") {
				this.getOwnerComponent().getRouter().navTo("dashboard");
				return;
			}
			this._loadHistory();
		},

		/** Map CC ↔ IO để hiển thị cặp đủ hai cột */
		_loadCcIoMaps: function () {
			var that = this;
			fetch(BACKEND + "/api/internal-orders")
				.then(function (r) { return r.json(); })
				.then(function (res) {
					if (!res || !res.success) { return; }
					that._ccToIOs = res.costCenterToIOs || {};
					that._ioToCC = res.ioToCostCenter || {};
					(res.data || []).forEach(function (io) {
						var sIO = String(io.InternalOrder || "").trim();
						var sCC = String(io.CostCenter || "").trim();
						if (!sIO || !sCC) { return; }
						that._ioToCC[sIO] = sCC;
						if (!that._ccToIOs[sCC]) { that._ccToIOs[sCC] = []; }
						if (that._ccToIOs[sCC].indexOf(sIO) === -1) {
							that._ccToIOs[sCC].push(sIO);
						}
					});
					var oModel = that.getView().getModel("hist");
					if (oModel) { oModel.refresh(true); }
				})
				.catch(function () { /* ignore */ });
		},

		_loadHistory: function () {
			var that = this;
			var oUser = this.getOwnerComponent().getModel("user").getData() || {};
			var oModel = this.getView().getModel("hist");
			var sEmail = oUser.email || "";
			var sRole = String(oUser.role || "").toUpperCase();

			if (!sEmail) {
				oModel.setProperty("/pending", []);
				oModel.setProperty("/history", []);
				return;
			}

			oModel.setProperty("/busy", true);

			var bApprover = (sRole === "PURCHASING" || sRole === "CFO" || sRole === "CEO");
			oModel.setProperty("/showPending", bApprover);

			if (sRole === "REQUESTER") {
				oModel.setProperty("/pageTitle", "Lịch sử đề nghị của tôi");
				oModel.setProperty("/historyTitle", "Toàn bộ đề nghị đã tạo");
			} else if (sRole === "PURCHASING") {
				oModel.setProperty("/pageTitle", "Phòng Mua sắm — Chờ xử lý & Lịch sử");
				oModel.setProperty("/pendingTitle", "Chờ Phòng Mua sắm duyệt");
				oModel.setProperty("/historyTitle", "Đã xử lý (Phòng Mua sắm)");
			} else if (sRole === "CFO") {
				oModel.setProperty("/pageTitle", "CFO — Chờ duyệt & Lịch sử");
				oModel.setProperty("/pendingTitle", "Đề nghị chờ CFO phê duyệt");
				oModel.setProperty("/historyTitle", "Đã xử lý (CFO)");
			} else if (sRole === "CEO") {
				oModel.setProperty("/pageTitle", "CEO — Chờ duyệt & Lịch sử");
				oModel.setProperty("/pendingTitle", "Đề nghị chờ CEO phê duyệt");
				oModel.setProperty("/historyTitle", "Đã xử lý (CEO)");
			} else {
				oModel.setProperty("/pageTitle", "Lịch sử đề nghị");
				oModel.setProperty("/historyTitle", "Đã duyệt / Từ chối");
			}

			var sUrl = BACKEND + "/api/approval/history"
				+ "?email=" + encodeURIComponent(sEmail)
				+ "&role=" + encodeURIComponent(sRole);

			fetch(sUrl)
				.then(function (r) { return r.json(); })
				.then(function (oResult) {
					oModel.setProperty("/busy", false);
					var aPending = (oResult && oResult.pending) ? oResult.pending : [];
					var aHistory = (oResult && oResult.history) ? oResult.history : [];
					that._tagSearchText(aPending);
					that._tagSearchText(aHistory);
					oModel.setProperty("/pending", aPending);
					oModel.setProperty("/history", aHistory);
					that._applyHistoryFilter();
				})
				.catch(function () {
					oModel.setProperty("/busy", false);
					oModel.setProperty("/pending", []);
					oModel.setProperty("/history", []);
					oModel.setProperty("/pendingCountText", "0 đề nghị");
					oModel.setProperty("/historyCountText", "0 đề nghị");
					MessageBox.error("Không tải được lịch sử đề nghị mua sắm. Vui lòng thử lại.");
				});
		},

		// onRefresh da XOA 21/08/2026 cung luc bo nut mui ten reload tren thanh tim kiem.
		// Danh sach van duoc nap lai moi lan vao man (_onRouteMatched -> _loadHistory).

		// ── TIM TRONG DANH SACH ────────────────────────────────────────────────
		//
		// BAN CU (hong tu dau, sua 23/08/2026): dung
		//     new Filter({ path: "", test: matchRow })
		// roi trong matchRow goi oCtx.getObject(). UI5 KHONG truyen binding context
		// vao ham test — no truyen GIA TRI tai path. Voi path rong thi gia tri do
		// chinh la object cua dong, khong co ham getObject -> nem TypeError ngay
		// trong luc loc -> ca loi goi filter() bi huy -> bang khong loc gi ca. Loi
		// nem trong callback nen chi hien o console, man hinh im lang nhu khong sao.
		//
		// BAN NAY: moi dong duoc gan san mot chuoi SearchText luc nap du lieu, roi
		// loc bang Filter chuan (Contains). Khong con ham test tu viet, khong con
		// phu thuoc vao hanh vi cua path rong.
		_tagSearchText: function (aRows) {
			var that = this;
			(aRows || []).forEach(function (o) {
				if (!o) { return; }
				// Gom ca gia tri TINH RA (ten phong ban, so ngan sach) chu khong chi
				// cac truong co san — nguoi dung tim "Cong nghe" hay "600165" deu ra.
				o.SearchText = [
					o.PRId, o.SapPRId, o.InternalId, o.DisplayId, o.RequesterEmail,
					that.formatCostCenters(o), that.formatInternalOrders(o)
				].map(function (v) { return String(v === null || v === undefined ? "" : v); })
					.join(" ").toLowerCase();
			});
			return aRows;
		},

		onSearch: function (oEvent) {
			// liveChange tra "newValue", nut kinh lup tra "query" — nhan ca hai.
			var sNew = oEvent.getParameter("newValue");
			this._sHistoryQuery = String(
				(sNew !== undefined && sNew !== null) ? sNew : (oEvent.getParameter("query") || "")
			).trim().toLowerCase();
			this._applyHistoryFilter();
		},

		_applyHistoryFilter: function () {
			var sQuery = this._sHistoryQuery || "";
			var aFilters = sQuery ? [new Filter("SearchText", FilterOperator.Contains, sQuery)] : [];

			["pendingTable", "historyTable"].forEach(function (sId) {
				var oTable = this.byId(sId);
				var oBinding = oTable && oTable.getBinding("items");
				if (oBinding) { oBinding.filter(aFilters); }
			}, this);

			this._updateCountTexts();
		},

		// So dem tren dau moi bang duoc dat luc nap du lieu nen truoc day no dung
		// yen khi loc — loc con 1 dong ma van ghi "13 de nghi". Doc lai tu binding
		// de con so luon khop voi so dong dang nhin thay.
		_updateCountTexts: function () {
			var oModel = this.getView().getModel("hist");
			if (!oModel) { return; }
			var oPending = this.byId("pendingTable");
			var oHistory = this.byId("historyTable");
			var oPb = oPending && oPending.getBinding("items");
			var oHb = oHistory && oHistory.getBinding("items");
			if (oPb) { oModel.setProperty("/pendingCountText", oPb.getLength() + " đề nghị"); }
			if (oHb) { oModel.setProperty("/historyCountText", oHb.getLength() + " đề nghị"); }
		},

		onItemPress: function (oEvent) {
			var oCtx = oEvent.getSource().getBindingContext("hist");
			if (!oCtx) { return; }
			var oItem = oCtx.getObject();
			if (!oItem) { return; }
			var sPrId = oItem.PRId || oItem.InternalId || oItem.SapPRId;
			if (sPrId) {
				this.getOwnerComponent().getRouter().navTo("prdetail", { prId: sPrId });
			}
		},

		_getItems: function (oPR) {
			if (!oPR) { return []; }
			if (Array.isArray(oPR.items)) { return oPR.items; }
			if (Array.isArray(oPR.Items)) { return oPR.Items; }
			if (Array.isArray(oPR.to_Items)) { return oPR.to_Items; }
			return [];
		},

		/** Thu thập cặp CC+IO, thiếu bên nào thì suy từ map */
		_collectPairs: function (oPR) {
			var aItems = this._getItems(oPR);
			var aPairs = [];
			var that = this;

			function add(sCC, sIO) {
				sCC = String(sCC || "").trim();
				sIO = String(sIO || "").trim();
				if (sCC && !sIO) {
					var a = that._ccToIOs[sCC] || [];
					sIO = a.length ? String(a[0]) : "";
				}
				if (sIO && !sCC) {
					sCC = String(that._ioToCC[sIO] || "").trim();
				}
				if (!sCC && !sIO) { return; }
				aPairs.push({ cc: sCC, io: sIO });
			}

			aItems.forEach(function (it) {
				if (!it) { return; }
				add(
					it.CostCenter || it.costCenter || it.Kostl,
					it.InternalOrder || it.internalOrder || it.Aufnr || it.OrderNo
				);
			});

			if (aPairs.length === 0 && oPR) {
				add(oPR.CostCenter || oPR.costCenter, oPR.InternalOrder || oPR.internalOrder);
			}

			var seen = {};
			return aPairs.filter(function (p) {
				var k = p.cc + "|" + p.io;
				if (seen[k]) { return false; }
				seen[k] = true;
				return true;
			});
		},

		formatCostCenters: function (oPR) {
			var a = this._collectPairs(oPR);
			if (!a.length) { return "—"; }
			var aOut = [];
			var seen = {};
			a.forEach(function (p) {
				if (!p.cc || seen[p.cc]) { return; }
				seen[p.cc] = true;
				aOut.push(VN_CC[p.cc] || p.cc);
			});
			return aOut.length ? aOut.join(", ") : "—";
		},

		formatInternalOrders: function (oPR) {
			var a = this._collectPairs(oPR);
			if (!a.length) { return "—"; }
			var aOut = [];
			var seen = {};
			a.forEach(function (p) {
				if (!p.io || seen[p.io]) { return; }
				seen[p.io] = true;
				aOut.push(p.io);
			});
			return aOut.length ? aOut.join(", ") : "—";
		},

		formatStatus: function (s) {
			s = String(s || "").toUpperCase();
			var map = {
				PENDING_PURCHASING: "Chờ Purchasing",
				PENDING_RFQ: "Đã duyệt — chờ hỏi giá (RFQ)",
				RFQ_SENT: "Đã gửi RFQ, chờ báo giá",
				QUOTATIONS_RECEIVED: "Đã có báo giá",
				AWARDED: "Đã chốt nhà cung cấp",
				PENDING_CFO: "Chờ CFO phê duyệt",
				PENDING_CEO: "Chờ CEO phê duyệt",
				APPROVED: "Đã duyệt — chờ tạo đơn hàng",
				REJECTED: "Từ chối — có thể lập lại",
				RETURNED: "Bị trả lại",
				CANCELLED: "Đã hủy",
				PO_CREATED: "Đã tạo đơn hàng và gửi nhà cung cấp",
				PO_RELEASED: "Đơn hàng đã duyệt và gửi nhà cung cấp",
				PO_REJECTED: "PO bị từ chối",
				OPENED: "Đã mở",
				OPEN: "Mở"
			};
			return map[s] || s;
		},

		formatStatusState: function (s) {
			s = String(s || "").toUpperCase();
			if (s === "APPROVED" || s === "OPENED" || s === "OPEN" || s === "PO_CREATED" || s === "PO_RELEASED") { return "Success"; }
			if (s === "REJECTED" || s === "RETURNED" || s === "PO_REJECTED") { return "Error"; }
			if (s === "CANCELLED") { return "None"; }
			if (s === "RFQ_SENT" || s === "QUOTATIONS_RECEIVED" || s === "AWARDED") { return "Warning"; }
			if (s.indexOf("PENDING") === 0) { return "Warning"; }
			return "None";
		},

		formatMoney: function (v) {
			return oMoneyFormat.format(Number(v) || 0);
		},

		formatDate: function (sIso) {
			if (!sIso) { return "—"; }
			try {
				return new Date(sIso).toLocaleString("vi-VN");
			} catch (e) {
				return sIso;
			}
		},

		onNavBack: function () {
			this.getOwnerComponent().getRouter().navTo("dashboard");
		}
	});
});