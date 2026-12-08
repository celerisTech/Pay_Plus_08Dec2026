/**
 * Module-specific Template Defaults
 * Stores and retrieves default templates for each module (Sales, Purchase, etc.)
 */

const STORAGE_KEY = 'module_template_defaults';

/**
 * Get default template ID for a specific module
 * @param {string} module - Module name ('Sales', 'Purchase', etc.)
 * @returns {number|null} Template ID or null if not set
 */
export function getModuleDefaultTemplate(module) {
  if (typeof window === 'undefined') return null;

  try {
    const defaults = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return defaults[module] || null;
  } catch (error) {
    console.error('Error reading module template defaults:', error);
    return null;
  }
}

/**
 * Set default template ID for a specific module
 * @param {string} module - Module name ('Sales', 'Purchase', etc.)
 * @param {number} templateId - Template ID to set as default
 */
export function setModuleDefaultTemplate(module, templateId) {
  if (typeof window === 'undefined') return;

  try {
    const defaults = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    defaults[module] = templateId;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(defaults));
    console.log(`Set default template for ${module}:`, templateId);
  } catch (error) {
    console.error('Error saving module template defaults:', error);
  }
}

/**
 * Clear default template for a specific module
 * @param {string} module - Module name ('Sales', 'Purchase', etc.)
 */
export function clearModuleDefaultTemplate(module) {
  if (typeof window === 'undefined') return;

  try {
    const defaults = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    delete defaults[module];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(defaults));
  } catch (error) {
    console.error('Error clearing module template defaults:', error);
  }
}

/**
 * Get module name from template type
 * @param {string} templateType - Template type ('Invoice', 'Purchase Bill', etc.)
 * @returns {string} Module name
 */
export function getModuleFromTemplateType(templateType) {
  const mapping = {
    'Invoice': 'Sales',
    'Purchase Bill': 'Purchase',
    'Purchase Order': 'Purchase',
    'Sales': 'Sales',
    'Purchase': 'Purchase',
  };

  return mapping[templateType] || templateType;
}

