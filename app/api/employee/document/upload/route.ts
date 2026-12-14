import { NextResponse } from 'next/server';
import { writeFile, mkdir } from 'fs/promises';
import { join } from 'path';
import { existsSync } from 'fs';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';

export async function POST(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
        }
        const canUpload = (await checkPermission(user, 'EMPLOYEE', 'create')) || (await checkPermission(user, 'EMPLOYEE', 'edit'));
        if (!canUpload) {
            return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
        }
        const formData = await request.formData();
        const file = formData.get('file') as File | null;
        const employeeId = formData.get('employeeId') as string | null;
        const documentType = formData.get('documentType') as string | null;

        if (!file) {
            return NextResponse.json({
                success: false,
                message: 'No file uploaded'
            }, { status: 400 });
        }

        // Validate file type (images only)
        const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'];
        if (!allowedTypes.includes(file.type)) {
            return NextResponse.json({
                success: false,
                message: 'Invalid file type. Only images (JPEG, PNG, GIF, WEBP) and PDF are allowed'
            }, { status: 400 });
        }

        // Validate file size (max 5MB)
        const maxSize = 5 * 1024 * 1024; // 5MB
        if (file.size > maxSize) {
            return NextResponse.json({
                success: false,
                message: 'File size exceeds 5MB limit'
            }, { status: 400 });
        }

        // Create uploads directory if it doesn't exist
        const uploadsDir = join(process.cwd(), 'public', 'uploads', 'documents');
        if (!existsSync(uploadsDir)) {
            await mkdir(uploadsDir, { recursive: true });
        }

        // Generate unique filename
        const timestamp = Date.now();
        const sanitizedDocType = documentType ? documentType.replace(/[^a-zA-Z0-9]/g, '_') : 'document';
        const fileExtension = file.name.split('.').pop() || 'jpg';
        const fileName = `${employeeId || 'temp'}_${sanitizedDocType}_${timestamp}.${fileExtension}`;
        const filePath = join(uploadsDir, fileName);

        // Convert file to buffer and save
        const bytes = await file.arrayBuffer();
        const buffer = Buffer.from(bytes);
        await writeFile(filePath, buffer);

        // Return relative path for database storage
        const relativePath = `/uploads/documents/${fileName}`;

        return NextResponse.json({
            success: true,
            message: 'File uploaded successfully',
            data: {
                filePath: relativePath,
                fileName: fileName,
                fileSize: file.size,
                fileType: file.type
            }
        });
    } catch (error: any) {
        console.error('Error uploading file:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error uploading file'
        }, { status: 500 });
    }
}

