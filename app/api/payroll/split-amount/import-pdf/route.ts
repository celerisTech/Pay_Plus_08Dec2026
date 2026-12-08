import { NextResponse } from 'next/server';
import { PDFParse } from 'pdf-parse';
import { verifyAuth, checkPermission } from '../../../utils/auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user.userId, 'SPLIT_AMOUNT', 'create')) ||
        (await checkPermission(user.userId, 'PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const formData = await request.formData();
        const file = formData.get('file') as File;
        if (!file) {
            return NextResponse.json({ success: false, message: 'No file uploaded' }, { status: 400 });
        }

        const buffer = await file.arrayBuffer();
        const pdfParser = new PDFParse({ data: new Uint8Array(buffer) });
        const textResult = await pdfParser.getText();
        const text = textResult.text;

        const lines = text.split('\n').map((l: string) => l.trim()).filter((l: string) => l.length > 0);
        
        // Return lines to client to parse them in the UI state
        return NextResponse.json({
            success: true,
            lines
        });
    } catch (error: any) {
        console.error('Error parsing PDF:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Failed to parse PDF file'
        }, { status: 500 });
    }
}
