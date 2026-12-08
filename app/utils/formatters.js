export const toTitleCase = (str) => {
    if (!str) return '';
    return str.replace(
        /\w\S*/g,
        (txt) => txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase()
    );
};

export const formatIndianNumber = (num) => {
    if (num === null || num === undefined || num === '') return '';
    // Convert to string and remove existing commas to avoid double formatting
    const n = num.toString().replace(/,/g, '');
    if (isNaN(n)) return num; // Return original if not a number

    const x = n.split('.');
    let x1 = x[0];
    const x2 = x.length > 1 ? '.' + x[1] : '';

    let lastThree = x1.substring(x1.length - 3);
    const otherNumbers = x1.substring(0, x1.length - 3);
    if (otherNumbers !== '') {
        lastThree = ',' + lastThree;
    }
    const res = otherNumbers.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + lastThree + x2;
    return res;
};

export const parseIndianNumber = (str) => {
    if (!str) return 0;
    if (typeof str === 'number') return str;
    return parseFloat(str.replace(/,/g, '')) || 0;
};
