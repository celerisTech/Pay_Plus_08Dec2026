import { NextRequest, NextResponse } from "next/server";
import pool, { RowDataPacket, ResultSetHeader } from "@/lib/db";
import { verifyAuth, checkPermission } from "../utils/auth";
import { logActivity } from "@/lib/activity-logger";

export const dynamic = "force-dynamic";

interface AddLeaveTypeRequest {
  pr_company_id: string;
  pr_leave_code: string;
  pr_leave_name: string;
  pr_is_paid?: number;
  pr_max_per_year?: number;
  pr_max_per_month?: number;
  pr_carry_forward_allowed?: number;
  pr_requires_approval?: number;
  pr_is_active?: number;
  pr_created_by?: string | null;
}

/* =======================
   GET - LIST LEAVE TYPES
======================= */
export async function GET(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: "Unauthorized access" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const activeOnly = searchParams.get("active_only") === "true" || searchParams.get("activeOnly") === "true";
  const userRole = (user.role || (user as any).pr_role || '').toUpperCase();
  const isSuperAdmin = ['ADMIN', 'OWNER', 'MASTER', 'SUPERADMIN', 'MANAGER'].includes(userRole);
  const isEmployee = Boolean(user.employeeId) || userRole === 'EMPLOYEE' || userRole === 'STAFF';

  // Allow all authenticated employees and managers to view active leave types for applying leave
  if (!isSuperAdmin && !isEmployee && !activeOnly) {
    const hasPermissionFlag = await checkPermission(user.userId, "LEAVE_TYPE", "view");
    if (!hasPermissionFlag) {
      return NextResponse.json({ message: "Permission denied" }, { status: 403 });
    }
  }

  try {
    const pr_company_id = searchParams.get("pr_company_id") || user.companyId || (user as any).pr_company_id || 1;
    const pr_leave_type_id = searchParams.get("pr_leave_type_id");

    if (pr_leave_type_id) {
      const [rows]: [RowDataPacket[], any] = await pool.query(
        `SELECT 
          pr_leave_type_id, pr_leave_code, pr_leave_name, pr_is_paid, 
          pr_max_per_year, pr_max_per_month, pr_carry_forward_allowed, 
          pr_requires_approval, pr_is_active, pr_company_id
        FROM pr_leave_type_master
        WHERE pr_leave_type_id = ?`,
        [pr_leave_type_id]
      );
      return NextResponse.json({ success: true, data: rows });
    }

    if (!pr_company_id) {
      return NextResponse.json(
        { success: false, message: "Company ID required" },
        { status: 400 }
      );
    }

    const activeOnly = searchParams.get("active_only") === "true" || searchParams.get("activeOnly") === "true";
    let query = `SELECT 
        pr_leave_type_id, pr_leave_code, pr_leave_name, pr_is_paid, 
        pr_max_per_year, pr_max_per_month, pr_carry_forward_allowed, 
        pr_requires_approval, pr_is_active
      FROM pr_leave_type_master
      WHERE pr_company_id = ?`;
    if (activeOnly) {
      query += ` AND pr_is_active = 1`;
    }
    query += ` ORDER BY pr_leave_name`;

    const [rows] = await pool.query(query, [pr_company_id]);

   const res = NextResponse.json({ success: true, data: rows });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } catch (error: any) {
    console.error("Fetch leave types error:", error);
    const res = NextResponse.json(
      { success: false, message: error.message || "Failed to fetch leave types" },
      { status: 500 }
    );
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }
}

/* =======================
   POST - ADD LEAVE TYPE
======================= */
export async function POST(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: "Unauthorized access" }, { status: 401 });
  }
  const hasPermissionFlag = await checkPermission(user.userId, "LEAVE_TYPE", "create");
  if (!hasPermissionFlag) {
    return NextResponse.json({ message: "Permission denied" }, { status: 403 });
  }

  try {
    const body: AddLeaveTypeRequest = await req.json();
    console.log("[API] POST /api/leave-type - Request Body:", body);

    const {
      pr_company_id,
      pr_leave_code,
      pr_leave_name,
      pr_is_paid = 0,
      pr_max_per_year = 0,
      pr_max_per_month = 0,
      pr_carry_forward_allowed = 0,
      pr_requires_approval = 0,
      pr_is_active = 1,
      pr_created_by = "SYSTEM"
    } = body;

    const missingFields = [];
    if (!pr_company_id) missingFields.push("pr_company_id");
    if (!pr_leave_code) missingFields.push("pr_leave_code");
    if (!pr_leave_name) missingFields.push("pr_leave_name");

    if (missingFields.length > 0) {
      console.warn("[API] POST /api/leave-type - Missing required fields:", missingFields);
      const res = NextResponse.json(
        {
          success: false,
          message: `Required fields missing: ${missingFields.join(", ")}`
        },
        { status: 400 }
      );
       res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }

    const [exists]: any = await pool.query(
      "SELECT 1 FROM pr_leave_type_master WHERE pr_company_id = ? AND pr_leave_code = ? LIMIT 1",
      [pr_company_id, pr_leave_code]
    );

    if (exists.length > 0) {
      const res = NextResponse.json(
        { success: false, message: "Leave code already exists" },
        { status: 409 }
      );
       res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }

    const normalizedMaxPerYear = Math.max(0, Number(pr_max_per_year) || 0);
    const normalizedMaxPerMonth = Math.max(0, Number(pr_max_per_month) || 0);

    const [result]: any = await pool.query(
      `INSERT INTO pr_leave_type_master (
        pr_company_id, pr_leave_code, pr_leave_name, pr_is_paid, 
        pr_max_per_year, pr_max_per_month, pr_carry_forward_allowed, 
        pr_requires_approval, pr_created_at, pr_created_by, 
        pr_updated_at, pr_updated_by, pr_is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, NOW(), ?, ?)`,
      [
        parseInt(pr_company_id),
        pr_leave_code,
        pr_leave_name,
        pr_is_paid,
        normalizedMaxPerYear,
        normalizedMaxPerMonth,
        pr_carry_forward_allowed,
        pr_requires_approval,
        pr_created_by,
        pr_created_by,
        pr_is_active
      ]
    );

    try {
      const [newRows]: any = await pool.query("SELECT * FROM pr_leave_type_master WHERE pr_leave_type_id = ?", [result.insertId]);
      await logActivity(
        parseInt(pr_company_id),
        "Leave Type",
        "pr_leave_type_master",
        result.insertId,
        "INSERT",
        null,
        newRows?.[0] || { pr_leave_type_id: result.insertId, pr_company_id: parseInt(pr_company_id), pr_leave_code, pr_leave_name, pr_is_paid, pr_max_per_year: normalizedMaxPerYear, pr_max_per_month: normalizedMaxPerMonth, pr_carry_forward_allowed, pr_requires_approval, pr_is_active },
        user?.userId ? String(user.userId) : (pr_created_by || user?.username || "SYSTEM"),
        null,
        "pr_leave_type_master_activity_logs"
      );
    } catch (logErr) {
      console.error("[ActivityLogger] Failed to log leave type INSERT:", logErr);
    }


   const res = NextResponse.json(
      {
        success: true,
        message: "Leave type added successfully",
        pr_leave_type_id: result.insertId
      },
      { status: 201 }
    );
     res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } catch (error: any) {
    console.error("Add leave type error:", error);
    const res = NextResponse.json(
      { success: false, message: error.message || "Internal server error" },
      { status: 500 }
    );
     res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }
}

/* =======================
   PUT - UPDATE LEAVE TYPE
======================= */
export async function PUT(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: "Unauthorized access" }, { status: 401 });
  }
  const hasPermissionFlag = await checkPermission(user.userId, "LEAVE_TYPE", "edit");
  if (!hasPermissionFlag) {
    return NextResponse.json({ message: "Permission denied" }, { status: 403 });
  }

  try {
    const body = await req.json();
    const {
      pr_leave_type_id,
      pr_leave_code,
      pr_leave_name,
      pr_is_paid,
      pr_max_per_year,
      pr_max_per_month,
      pr_carry_forward_allowed,
      pr_requires_approval,
      pr_is_active,
      pr_updated_by = "SYSTEM"
    } = body;

    if (!pr_leave_type_id) {
      return NextResponse.json(
        { success: false, message: "Leave type ID required" },
        { status: 400 }
      );
    }

    const normalizedMaxPerYear = Math.max(0, Number(pr_max_per_year) || 0);
    const normalizedMaxPerMonth = Math.max(0, Number(pr_max_per_month) || 0);

    const [oldRows]: any = await pool.query(
      "SELECT * FROM pr_leave_type_master WHERE pr_leave_type_id = ?",
      [pr_leave_type_id]
    );

    await pool.query(
      `UPDATE pr_leave_type_master SET
        pr_leave_code=?, pr_leave_name=?, pr_is_paid=?, pr_max_per_year=?, 
        pr_max_per_month=?, pr_carry_forward_allowed=?, pr_requires_approval=?, 
        pr_is_active=?, pr_updated_at=NOW(), pr_updated_by=?
      WHERE pr_leave_type_id=?`,
      [
        pr_leave_code,
        pr_leave_name,
        pr_is_paid,
        normalizedMaxPerYear,
        normalizedMaxPerMonth,
        pr_carry_forward_allowed,
        pr_requires_approval,
        pr_is_active,
        pr_updated_by,
        pr_leave_type_id
      ]
    );

    const [newRows]: any = await pool.query(
      "SELECT * FROM pr_leave_type_master WHERE pr_leave_type_id = ?",
      [pr_leave_type_id]
    );
    if (oldRows && oldRows.length > 0) {
      await logActivity(
        oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
        "Leave Type",
        "pr_leave_type_master",
        pr_leave_type_id,
        "UPDATE",
        oldRows[0],
        newRows?.[0] || null,
        user?.userId ? String(user.userId) : (pr_updated_by || user?.username || "SYSTEM"),
        null,
        "pr_leave_type_master_activity_logs"
      );
    }

    const res = NextResponse.json({ success: true, message: "Updated successfully" });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } catch (error: any) {
    console.error("Update leave type error:", error);
    const res = NextResponse.json(
      { success: false, message: error.message || "Update failed" },
      { status: 500 }
    );
     res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }
}

/* =======================
   DELETE - REMOVE LEAVE TYPE
======================= */
export async function DELETE(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: "Unauthorized access" }, { status: 401 });
  }
  const hasPermissionFlag = await checkPermission(user.userId, "LEAVE_TYPE", "delete");
  if (!hasPermissionFlag) {
    return NextResponse.json({ message: "Permission denied" }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ success: false, message: "ID required" }, { status: 400 });
    }

    const connection = await pool.getConnection();
    let oldLeaveType: any = null;
    try {
      await connection.beginTransaction();
      const [oldRows]: any = await connection.query("SELECT * FROM pr_leave_type_master WHERE pr_leave_type_id = ?", [id]);
      oldLeaveType = oldRows?.[0] || null;
      await connection.query("DELETE FROM pr_employee_leave_entitlement WHERE pr_leave_type_id = ?", [id]);
      await connection.query("DELETE FROM pr_leave_allocation WHERE pr_leave_type_id = ?", [id]);
      await connection.query("DELETE FROM pr_leave_request WHERE pr_leave_type_id = ?", [id]);
      const [deleteResult]: any = await connection.query("DELETE FROM pr_leave_type_master WHERE pr_leave_type_id = ?", [id]);
      await connection.commit();

      if (!deleteResult || deleteResult.affectedRows === 0) {
        const notFoundRes = NextResponse.json({ success: false, message: "Leave type not found" }, { status: 404 });
        notFoundRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        notFoundRes.headers.set('Pragma', 'no-cache');
        notFoundRes.headers.set('Expires', '0');
        return notFoundRes;
      }
    } catch (txError) {
      await connection.rollback();
      throw txError;
    } finally {
      connection.release();
    }

    if (oldLeaveType) {
      await logActivity(
        oldLeaveType.pr_company_id ? Number(oldLeaveType.pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
        "Leave Type",
        "pr_leave_type_master",
        id,
        "DELETE",
        oldLeaveType,
        null,
        user?.userId ? String(user.userId) : (user?.username || "SYSTEM"),
        null,
        "pr_leave_type_master_activity_logs"
      );
    }

    const res = NextResponse.json({ success: true, message: "Leave type deleted successfully" });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } catch (error: any) {
    console.error("Delete leave type error:", error);
    const res = NextResponse.json({ success: false, message: error.message }, { status: 500 });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }
}