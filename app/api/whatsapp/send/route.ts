import { NextRequest, NextResponse } from "next/server";
import { sendWhatsAppGeneralAlert } from "@/lib/msg91-whatsapp";
import { verifyAuth, checkPermission } from "@/app/api/utils/auth";

export async function POST(req: NextRequest) {
  try {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const canSend =
      (await checkPermission(user, "MESS_WHATSAPP", "create")) ||
      (await checkPermission(user, "PAYROLL", "create"));
    if (!canSend) {
      return NextResponse.json({ success: false, error: "Permission Denied" }, { status: 403 });
    }
    const body = await req.json();

    const {
      toMobileNumber,
      name,
      messMobileNumber,
      time,
      notice,
      details,
      contactNumber,
    } = body;

    if (!toMobileNumber) {
      return NextResponse.json(
        { success: false, error: "toMobileNumber is required" },
        { status: 400 }
      );
    }

    const result = await sendWhatsAppGeneralAlert({
      toMobileNumber,
      name,
      messMobileNumber,
      time,
      notice,
      details,
      contactNumber,
    });

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error, data: result.data },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: "WhatsApp alert sent successfully via MSG91",
      data: result.data,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Internal server error" },
      { status: 500 }
    );
  }
}
