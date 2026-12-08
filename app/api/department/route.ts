import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";
import {
    getAllDepartments,
    getDepartmentById,
    createDepartment,
    updateDepartment,
    deleteDepartment,
    checkDuplicateDepartment
} from "@/lib/db-departments";
import { verifyAuth, checkPermission } from "../utils/auth";
import { logActivity } from "@/lib/activity-logger";

export async function POST(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user, 'DEPARTMENT', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await req.json();

        const {
            pr_company_id,
            pr_department_code,
            pr_department_name,
            pr_department_description,
            pr_created_by,
            pr_is_active,
        } = body;

        if (!pr_department_name) {
            return NextResponse.json(
                { message: "Department name is required" },
                { status: 400 }
            );
        }

        const companyId = pr_company_id ? parseInt(pr_company_id) : undefined;
        const departmentCode = pr_department_code?.trim() || null;

        const isDuplicate = await checkDuplicateDepartment(departmentCode, pr_department_name, companyId);

        if (isDuplicate) {
            return NextResponse.json(
                { message: departmentCode ? "Department Code or Department Name already exists." : "Department Name already exists." },
                { status: 409 }
            );
        }

        const pr_department_id = await createDepartment({
            pr_company_id: companyId as any,
            pr_department_code: departmentCode,
            pr_department_name,
            pr_department_description,
            pr_created_by,
            pr_is_active: pr_is_active !== undefined ? !!pr_is_active : true,
        });

        try {
            const createdDept = await getDepartmentById(pr_department_id);
            await logActivity(
                companyId ?? (createdDept?.pr_company_id ? Number(createdDept.pr_company_id) : null),
                'Department',
                'pr_department_master',
                pr_department_id,
                'INSERT',
                null,
                createdDept || { pr_department_id, pr_company_id: companyId ?? null, pr_department_code: departmentCode, pr_department_name, pr_department_description },
                user?.userId ? String(user.userId) : (pr_created_by || user?.username || 'SYSTEM'),
                null,
                'pr_department_master_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log department INSERT:', logErr);
        }

        return NextResponse.json(
            {
                success: true,
                message: "Department created successfully",
                pr_department_id
            },
            { status: 201 }
        );
    } catch (error: any) {
        console.error("Department insert error:", error);
        return NextResponse.json(
            {
                message: "Internal server error",
                error: error.message,
                sqlError: error.sqlMessage
            },
            { status: 500 }
        );
    }
}


export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const clientTypeHeader = (request.headers.get('x-client-type') || '').toLowerCase();
    const isMobileClient = clientTypeHeader === 'mobile';

    const hasPermissionFlag = await checkPermission(user, 'DEPARTMENT', 'view');
    if (!hasPermissionFlag && !isMobileClient) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const viewAll = searchParams.get('view') === 'all';
        const reqCompanyId = searchParams.get('companyId') || searchParams.get('company_id') || request.headers.get('x-company-id');
        const isSuperUser = ['ADMIN', 'SUPERADMIN', 'OWNER'].includes((user.role || '').toUpperCase());
        const effectiveCompanyId = reqCompanyId ? parseInt(reqCompanyId) : (!isSuperUser && user.companyId ? user.companyId : undefined);
        const id = searchParams.get('id');

        if (id) {
            const department = await getDepartmentById(parseInt(id));
            return NextResponse.json({ success: true, data: department ? [department] : [] });
        }

        const departments = await getAllDepartments(
            effectiveCompanyId,
            viewAll
        );

        return NextResponse.json({ success: true, data: departments });
    } catch (error: any) {
        console.error('Error fetching departments:', error);
        return NextResponse.json({ success: false, message: 'Error fetching departments', error: error.message }, { status: 500 });
    }
}

export async function PUT(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user, 'DEPARTMENT', 'edit');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await req.json();

        const {
            pr_department_id,
            pr_company_id,
            pr_department_code,
            pr_department_name,
            pr_department_description,
            pr_updated_by,
            pr_is_active,
        } = body;

        if (!pr_department_id) {
            return NextResponse.json(
                { message: "Department ID is required" },
                { status: 400 }
            );
        }

        if (!pr_department_name) {
            return NextResponse.json(
                { message: "Department name is required" },
                { status: 400 }
            );
        }

        const companyId = pr_company_id ? parseInt(pr_company_id) : undefined;
        const deptId = parseInt(pr_department_id);
        const departmentCode = pr_department_code?.trim() || null;

        const isDuplicate = await checkDuplicateDepartment(
            departmentCode,
            pr_department_name,
            companyId,
            deptId
        );

        if (isDuplicate) {
            return NextResponse.json(
                { message: departmentCode ? "Department Code or Department Name already exists." : "Department Name already exists." },
                { status: 409 }
            );
        }

        const oldDept = await getDepartmentById(deptId);

        const success = await updateDepartment(deptId, {
            pr_company_id: companyId as any,
            pr_department_code: departmentCode,
            pr_department_name,
            pr_department_description,
            pr_is_active: pr_is_active !== undefined ? !!pr_is_active : true,
            pr_updated_by,
        });

        if (!success) {
            return NextResponse.json(
                { message: "Department not found" },
                { status: 404 }
            );
        }

        try {
            const newDept = await getDepartmentById(deptId);
            await logActivity(
                companyId ?? (newDept?.pr_company_id ? Number(newDept.pr_company_id) : (oldDept?.pr_company_id ? Number(oldDept.pr_company_id) : null)),
                'Department',
                'pr_department_master',
                deptId,
                'UPDATE',
                oldDept,
                newDept,
                user?.userId ? String(user.userId) : (pr_updated_by || user?.username || 'SYSTEM'),
                null,
                'pr_department_master_activity_logs'
            );
        } catch {}

        return NextResponse.json({
            success: true,
            message: "Department updated successfully",
        });

    } catch (error: any) {
        console.error("Department update error:", error);
        return NextResponse.json({ message: "Error updating department", error: error.message }, { status: 500 });
    }
}

export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user, 'DEPARTMENT', 'delete');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json({ message: 'Department ID is required' }, { status: 400 });
        }

        const deptId = parseInt(id);
        const oldDept = await getDepartmentById(deptId);

        await deleteDepartment(deptId);

        if (oldDept) {
            try {
                await logActivity(
                    oldDept.pr_company_id ? Number(oldDept.pr_company_id) : null,
                    'Department',
                    'pr_department_master',
                    deptId,
                    'DELETE',
                    oldDept,
                    null,
                    user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                    null,
                    'pr_department_master_activity_logs'
                );
            } catch {}
        }

        return NextResponse.json({ success: true, message: 'Department deleted successfully' });
    } catch (error: any) {
        if (
            error.code === 'ER_ROW_IS_REFERENCED_2' ||
            error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' ||
            error.code === 'SQLITE_CONSTRAINT' ||
            (error.message && error.message.toLowerCase().includes('foreign key constraint'))
        ) {
            return NextResponse.json({
                message: "Department is used so you can't delete",
            }, { status: 409 });
        }

        return NextResponse.json({
            message: 'Error deleting department',
            error: error.message,
            sqlError: error.sqlMessage
        }, { status: 500 });
    }
}
