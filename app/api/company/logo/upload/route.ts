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
        const canUpload = (await checkPermission(user, 'COMPANY', 'edit')) || (await checkPermission(user, 'COMPANY', 'create'));
        if (!canUpload) {
            return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
        }
        const contentType = request.headers.get('content-type') || '';
        let fileBuffer: Buffer | null = null;
        let fileExtension = 'png';
        let companyId: string | null = null;

        // Ensure uploads directory exists
        const uploadsDir = join(process.cwd(), 'public', 'uploads', 'logos');
        if (!existsSync(uploadsDir)) {
            await mkdir(uploadsDir, { recursive: true });
        }

        if (contentType.includes('application/json')) {
            const body = await request.json();
            companyId = body.companyId ? String(body.companyId) : null;
            const rawImage = body.image || body.base64 || body.imageBase64;

            if (!rawImage) {
                return NextResponse.json({ success: false, message: 'No image data provided' }, { status: 400 });
            }

            // Check if data URL format: data:image/png;base64,...
            if (rawImage.startsWith('data:image/')) {
                const matches = rawImage.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
                if (matches && matches.length === 3) {
                    fileExtension = matches[1].replace('jpeg', 'jpg');
                    fileBuffer = Buffer.from(matches[2], 'base64');
                } else {
                    fileBuffer = Buffer.from(rawImage.split(',')[1] || rawImage, 'base64');
                }
            } else {
                fileBuffer = Buffer.from(rawImage, 'base64');
            }
        } else {
            // FormData handling
            const formData = await request.formData();
            const file = formData.get('file') as File | null;
            companyId = formData.get('companyId') as string | null;

            if (!file) {
                return NextResponse.json({ success: false, message: 'No file uploaded' }, { status: 400 });
            }

            const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
            if (!allowedTypes.includes(file.type)) {
                return NextResponse.json({
                    success: false,
                    message: 'Invalid file type. Only images (JPEG, PNG, GIF, WEBP) are allowed'
                }, { status: 400 });
            }

            const maxSize = 5 * 1024 * 1024; // 5MB limit
            if (file.size > maxSize) {
                return NextResponse.json({ success: false, message: 'File size exceeds 5MB limit' }, { status: 400 });
            }

            fileExtension = file.name.split('.').pop() || 'jpg';
            const bytes = await file.arrayBuffer();
            fileBuffer = Buffer.from(bytes);
        }

        if (!fileBuffer || fileBuffer.length === 0) {
            return NextResponse.json({ success: false, message: 'Invalid or empty image buffer' }, { status: 400 });
        }

        const timestamp = Date.now();
        const fileName = `logo_${companyId || 'comp'}_${timestamp}.${fileExtension}`;
        const filePath = join(uploadsDir, fileName);

        await writeFile(filePath, fileBuffer);

        const relativePath = `/uploads/logos/${fileName}`;

        const res = NextResponse.json({
            success: true,
            message: 'Logo uploaded successfully',
            data: {
                filePath: relativePath,
                fileName: fileName
            }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error uploading logo:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error uploading logo'
        }, { status: 500 });
    }
}
