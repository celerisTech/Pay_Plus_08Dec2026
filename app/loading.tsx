export default function Loading() {
    return (
        <div className="w-full h-full p-6 animate-pulse">
            {/* Top Slim Progress Bar */}
            <div className="fixed top-0 left-0 right-0 h-[3px] bg-gradient-to-r from-blue-600 via-indigo-500 to-purple-600 z-[9999] animate-[shimmer_1.5s_infinite]" />
            
            {/* Header Skeleton */}
            <div className="flex justify-between items-center mb-6">
                <div className="space-y-2">
                    <div className="h-6 w-48 bg-gray-200 rounded-md"></div>
                    <div className="h-4 w-32 bg-gray-100 rounded-md"></div>
                </div>
                <div className="h-9 w-28 bg-gray-200 rounded-md"></div>
            </div>

            {/* Quick Cards Skeleton */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-24 bg-white border border-gray-200 rounded-xl p-4 flex items-center gap-3 shadow-sm">
                        <div className="w-12 h-12 rounded-xl bg-gray-100"></div>
                        <div className="space-y-2 flex-1">
                            <div className="h-3 w-16 bg-gray-200 rounded"></div>
                            <div className="h-5 w-24 bg-gray-300 rounded"></div>
                        </div>
                    </div>
                ))}
            </div>

            {/* Table / Content Area Skeleton */}
            <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm space-y-4">
                <div className="flex justify-between items-center border-b border-gray-100 pb-3">
                    <div className="h-4 w-36 bg-gray-200 rounded"></div>
                    <div className="h-8 w-48 bg-gray-100 rounded-md"></div>
                </div>
                {[1, 2, 3, 4, 5].map((i) => (
                    <div key={i} className="flex items-center gap-4 py-2 border-b border-gray-50">
                        <div className="w-9 h-9 rounded-full bg-gray-100"></div>
                        <div className="h-4 flex-1 bg-gray-100 rounded"></div>
                        <div className="h-4 w-28 bg-gray-100 rounded"></div>
                        <div className="h-4 w-20 bg-gray-100 rounded"></div>
                    </div>
                ))}
            </div>
        </div>
    );
}
