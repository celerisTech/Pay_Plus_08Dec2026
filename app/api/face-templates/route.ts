import { NextRequest, NextResponse } from "next/server";
import pool, { RowDataPacket, ResultSetHeader } from "@/lib/db";
import { verifyAuth } from "../utils/auth";
import { logActivity } from "@/lib/activity-logger";

export const dynamic = "force-dynamic";

/* ==========================================
   GET - Fetch face templates (employee-wise or single template)
   ========================================== */
export async function GET(req: NextRequest) {
  const { authenticated } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: "Unauthorized access" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const employeeId = searchParams.get("employee_id") || searchParams.get("employeeId");
    const templateId = searchParams.get("template_id");

    if (!employeeId && !templateId) {
      return NextResponse.json({ message: "employee_id or template_id required" }, { status: 400 });
    }

    if (templateId) {
      const [rows]: [RowDataPacket[], any] = await pool.query(
        `SELECT template_id, employee_id, pose_label, model_version, quality_score, frame_path, created_at
         FROM face_templates
         WHERE template_id = ?`,
        [templateId]
      );
      if (rows.length === 0) {
        return NextResponse.json({ message: "Face template not found" }, { status: 404 });
      }
      return NextResponse.json({ data: rows[0] });
    }

    // Lookup employee numeric ID & pr_employee_id string if employeeId is provided
    let idsToMatch: (string | number)[] = [employeeId!];
    try {
      const [empRows]: [RowDataPacket[], any] = await pool.query(
        `SELECT id, pr_employee_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1`,
        [employeeId, employeeId]
      );
      if (empRows.length > 0) {
        const emp = empRows[0];
        idsToMatch = Array.from(new Set([emp.id, emp.pr_employee_id, String(emp.id), String(emp.pr_employee_id)].filter(Boolean)));
      }
    } catch (e) {
      console.warn("Could not query pr_employee_master during face_templates GET:", e);
    }

    const placeholders = idsToMatch.map(() => "?").join(",");
    const [templates]: [RowDataPacket[], any] = await pool.query(
      `SELECT template_id, employee_id, pose_label, model_version, quality_score, frame_path, created_at
       FROM face_templates
       WHERE employee_id IN (${placeholders})
       ORDER BY created_at DESC`,
      idsToMatch
    );

    return NextResponse.json({
      employee_id: employeeId,
      count: templates.length,
      is_enrolled: templates.length > 0,
      data: templates
    });
  } catch (error: any) {
    console.error("Error fetching face templates:", error);
    return NextResponse.json(
      { message: "Failed to fetch face templates", error: error.message },
      { status: 500 }
    );
  }
}

/* ==========================================
   DELETE - Delete face templates (employee-wise or single template)
   ========================================== */
export async function DELETE(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: "Unauthorized access" }, { status: 401 });
  }
  const actorName = user?.username || user?.userId || "SYSTEM";

  try {
    const { searchParams } = new URL(req.url);
    let employeeId = searchParams.get("employee_id") || searchParams.get("employeeId");
    let templateId = searchParams.get("template_id");

    // Also check body if not in query params
    if (!employeeId && !templateId) {
      try {
        const body = await req.json();
        employeeId = body.employee_id || body.employeeId;
        templateId = body.template_id || body.templateId;
      } catch (e) {
        // body may be empty
      }
    }

    if (!employeeId && !templateId) {
      return NextResponse.json({ message: "employee_id or template_id required for deletion" }, { status: 400 });
    }

    if (templateId) {
      const [oldFaceRows]: [RowDataPacket[], any] = await pool.query(
        `SELECT template_id, pr_company_id, employee_id, pose_label, model_version, quality_score, frame_path, created_at FROM face_templates WHERE template_id = ? LIMIT 1`,
        [templateId]
      );
      const [result]: [ResultSetHeader, any] = await pool.query(
        `DELETE FROM face_templates WHERE template_id = ?`,
        [templateId]
      );
      if (result.affectedRows > 0) {
        const oldFace = oldFaceRows?.[0] ?? null;
        await logActivity(
          oldFace?.pr_company_id ?? null,
          "Face Templates",
          "face_templates",
          templateId,
          "DELETE",
          oldFace,
          null,
          actorName,
          oldFace?.employee_id ?? null,
          "face_templates_activity_logs"
        );
      }
      return NextResponse.json({
        success: true,
        message: "Face template deleted successfully",
        deletedCount: result.affectedRows
      });
    }

    // Delete all face templates for an employee
    let idsToMatch: (string | number)[] = [employeeId!];
    try {
      const [empRows]: [RowDataPacket[], any] = await pool.query(
        `SELECT id, pr_employee_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1`,
        [employeeId, employeeId]
      );
      if (empRows.length > 0) {
        const emp = empRows[0];
        idsToMatch = Array.from(new Set([emp.id, emp.pr_employee_id, String(emp.id), String(emp.pr_employee_id)].filter(Boolean)));
      }
    } catch (e) {
      console.warn("Could not query pr_employee_master during face_templates DELETE:", e);
    }

    const placeholders = idsToMatch.map(() => "?").join(",");
    const [oldFaceRows]: [RowDataPacket[], any] = await pool.query(
      `SELECT template_id, pr_company_id, employee_id, pose_label, model_version, quality_score, frame_path, created_at FROM face_templates WHERE employee_id IN (${placeholders})`,
      idsToMatch
    );
    const [result]: [ResultSetHeader, any] = await pool.query(
      `DELETE FROM face_templates WHERE employee_id IN (${placeholders})`,
      idsToMatch
    );
    if (result.affectedRows > 0 && oldFaceRows.length > 0) {
      for (const oldFace of oldFaceRows) {
        await logActivity(
          oldFace.pr_company_id ?? null,
          "Face Templates",
          "face_templates",
          oldFace.template_id,
          "DELETE",
          oldFace,
          null,
          actorName,
          oldFace.employee_id ?? (Number.isFinite(Number(employeeId)) ? Number(employeeId) : null),
          "face_templates_activity_logs"
        );
      }
    }

    return NextResponse.json({
      success: true,
      message: `Deleted ${result.affectedRows} face template(s) for employee`,
      employee_id: employeeId,
      deletedCount: result.affectedRows
    });
  } catch (error: any) {
    console.error("Error deleting face templates:", error);
    return NextResponse.json(
      { message: "Failed to delete face templates", error: error.message },
      { status: 500 }
    );
  }
}
