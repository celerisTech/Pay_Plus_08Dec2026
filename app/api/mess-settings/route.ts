import { NextRequest, NextResponse } from "next/server";
import {
  getMessSettings,
  saveMessSettings,
  getPresentMembersCount,
  sendMessPresentCountNotification,
  checkAndTriggerScheduledMessNotification,
} from "@/lib/mess-whatsapp-service";

import { getCompanyPhone } from "@/lib/db-payroll";
import { verifyAuth, checkPermission } from "../utils/auth";

export const dynamic = "force-dynamic";

// GET: Retrieve current Mess settings & today's present count
export async function GET(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized access" }, { status: 401 });
  }
  const canView = await checkPermission(user, "MESS_WHATSAPP", "view");
  if (!canView) {
    return NextResponse.json({ success: false, error: "Permission denied" }, { status: 403 });
  }
  try {
    const settings = await getMessSettings();
    const presentData = await getPresentMembersCount();
    const companyPhone = await getCompanyPhone();

    return NextResponse.json({
      success: true,
      settings,
      todayStats: presentData,
      companyPhone,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Failed to fetch mess settings" },
      { status: 500 }
    );
  }
}

// POST: Save/Update Mess settings
export async function POST(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized access" }, { status: 401 });
  }
  const canModify =
    (await checkPermission(user, "MESS_WHATSAPP", "edit")) ||
    (await checkPermission(user, "MESS_WHATSAPP", "create"));
  if (!canModify) {
    return NextResponse.json({ success: false, error: "Permission denied" }, { status: 403 });
  }
  try {
    const body = await req.json();
    const { messMobileNumber = "", scheduleTime = "", isEnabled = false } = body;

    if (isEnabled && (!String(messMobileNumber).trim() || !String(scheduleTime).trim())) {
      return NextResponse.json(
        { success: false, error: "messMobileNumber and scheduleTime are required when auto-notification is enabled" },
        { status: 400 }
      );
    }

    const updatedSettings = await saveMessSettings(
      String(messMobileNumber),
      String(scheduleTime),
      Boolean(isEnabled),
      user?.userId ? String(user.userId) : (user?.username || "SYSTEM")
    );

    // Automatically check if the scheduled time matches current time right now upon saving
    const cronResult = await checkAndTriggerScheduledMessNotification();

    return NextResponse.json({
      success: true,
      message: cronResult.triggered
        ? `Mess WhatsApp settings saved & report automatically sent at ${scheduleTime}!`
        : isEnabled
          ? `Mess WhatsApp settings saved successfully. Auto-notification scheduled for ${scheduleTime} daily.`
          : `Mess WhatsApp settings saved successfully.`,
      settings: updatedSettings,
      cronResult,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Failed to update mess settings" },
      { status: 500 }
    );
  }
}
