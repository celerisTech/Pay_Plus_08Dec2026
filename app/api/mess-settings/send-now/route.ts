import { NextRequest, NextResponse } from "next/server";
import { sendMessPresentCountNotification } from "@/lib/mess-whatsapp-service";
import { verifyAuth, checkPermission } from "../../utils/auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized access" }, { status: 401 });
  }
  const canSend =
    (await checkPermission(user, "MESS_WHATSAPP", "create")) ||
    (await checkPermission(user, "MESS_WHATSAPP", "edit"));
  if (!canSend) {
    return NextResponse.json({ success: false, error: "Permission denied" }, { status: 403 });
  }
  try {
    let body = {};
    try {
      body = await req.json();
    } catch (e) {}

    const { messMobileNumber, targetDate } = body as any;

    const result = await sendMessPresentCountNotification({
      messMobileNumber,
      targetDate,
      isTest: false,
    });

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: result.error || "Failed to send WhatsApp message",
          data: result,
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: `WhatsApp alert with today's present member count sent to ${result.recipientMobile}`,
      data: result,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Failed to send mess notification" },
      { status: 500 }
    );
  }
}
