import { NextRequest, NextResponse } from "next/server";
import { checkAndTriggerScheduledMessNotification } from "@/lib/mess-whatsapp-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleCronCheck();
}

export async function POST(req: NextRequest) {
  return handleCronCheck();
}

async function handleCronCheck() {
  try {
    const result = await checkAndTriggerScheduledMessNotification();
    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      cronResult: result,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Cron execution failed" },
      { status: 500 }
    );
  }
}
