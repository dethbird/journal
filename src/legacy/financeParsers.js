// Inactive parsers retained for the optional R2 Finance roadmap item.
// No registration, OAuth, Drive transport, or database writes occur here.
import { parse } from 'csv-parse/sync';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse');

const parseAmexCSV = (csvContent) => {
  const records = parse(csvContent, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  });

  return records.map((row) => ({
    date: row.Date,
    description: row.Description,
    amount: parseFloat(row.Amount) || 0,
    extendedDetails: row['Extended Details'],
    statementDescription: row['Appears On Your Statement As'],
    address: row.Address,
    cityState: row['City/State'],
    zipCode: row['Zip Code'],
    country: row.Country,
    reference: row.Reference?.replace(/'/g, ''), // Remove quotes from reference
    category: row.Category,
  }));
};

/**
 * Parse Chase Credit Card CSV format
 * Columns: Transaction Date, Post Date, Description, Category, Type, Amount, Memo
 * Note: Chase uses negative amounts for charges, positive for payments/refunds
 */
const parseChaseCSV = (csvContent) => {
  const records = parse(csvContent, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  });

  return records.map((row) => {
    const amount = parseFloat(row.Amount) || 0;
    
    return {
      date: row['Transaction Date'],
      postDate: row['Post Date'],
      description: row.Description,
      amount: amount,
      category: row.Category || '',
      type: row.Type || '',
      memo: row.Memo || '',
      reference: `${row['Transaction Date']}-${amount.toFixed(2)}-${row.Description}`.substring(0, 50),
    };
  });
};

/**
 * Parse Chase Checking Account CSV format
 * Columns: Details, Posting Date, Description, Amount, Type, Balance, Check or Slip #
 * Note: Chase uses negative amounts for debits, positive for credits
 */
const parseChaseCheckingCSV = (csvContent) => {
  const records = parse(csvContent, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  });

  return records.map((row) => {
    const amount = parseFloat(row.Amount) || 0;
    const postingDate = row['Posting Date'] || row['Details'];
    
    return {
      date: postingDate,
      postDate: postingDate,
      description: row.Description || '',
      amount: amount,
      category: row.Category || '',
      type: row.Type || '',
      memo: row['Check or Slip #'] || '',
      balance: row.Balance ? parseFloat(row.Balance) : null,
      reference: `${postingDate}-${amount.toFixed(2)}-${row.Description || ''}`.substring(0, 50),
    };
  });
};

/**
 * Parse Chime PDF statement format
 * Extracts transactions section between "Transactions" and "Yearly Summary"
 * Parses rows with pattern: DATE DESCRIPTION TYPE AMOUNT NET_AMOUNT DATE
 */
const parseChimePDF = async (pdfBuffer) => {
  try {
    const data = await pdfParse(pdfBuffer);
    const text = data.text;

    // Find transactions section
    const startMarker = 'Transactions';
    const startIdx = text.indexOf(startMarker);
    
    // Try different end markers (checking vs savings statements)
    const possibleEndMarkers = ['Yearly Summary', 'Program Details', 'Questions?', 'Interest Accrued', 'Annual Percentage'];
    let endIdx = -1;
    let usedEndMarker = '';
    
    for (const marker of possibleEndMarkers) {
      const idx = text.indexOf(marker, startIdx);
      if (idx !== -1 && (endIdx === -1 || idx < endIdx)) {
        endIdx = idx;
        usedEndMarker = marker;
      }
    }

    if (startIdx === -1 || endIdx === -1) {
      console.log('[finance] Could not find transaction section in PDF');
      return [];
    }

    // Extract and normalize text
    let txSection = text.substring(startIdx + startMarker.length, endIdx);
    // Normalize whitespace: collapse multiple spaces/newlines into single space
    txSection = txSection.replace(/\s+/g, ' ').trim();

    // Split into rows by detecting leading date pattern MM/DD/YYYY
    const datePattern = /(\d{2}\/\d{2}\/\d{4})/g;
    const transactions = [];
    let match;
    const datePositions = [];

    // Find all date positions
    while ((match = datePattern.exec(txSection)) !== null) {
      datePositions.push({ index: match.index, date: match[1] });
    }

    // Parse each transaction (between consecutive dates)
    for (let i = 0; i < datePositions.length; i++) {
      const start = datePositions[i].index;
      const end = i < datePositions.length - 1 ? datePositions[i + 1].index : txSection.length;
      const rowText = txSection.substring(start, end).trim();

      // Extract dates (first and last)
      const dates = rowText.match(/\d{2}\/\d{2}\/\d{4}/g);
      if (!dates || dates.length < 1) continue;
      
      const transactionDate = dates[0];
      const settlementDate = dates.length > 1 ? dates[dates.length - 1] : dates[0];

      // Extract amounts (look for $XXX.XX patterns, can be negative)
      const amountPattern = /-?\$[\d,]+\.\d{2}/g;
      const amounts = rowText.match(amountPattern);
      if (!amounts || amounts.length < 1) {
        continue;
      }

      const amount = parseFloat(amounts[0].replace(/[$,]/g, '')) || 0;
      const netAmount = amounts.length > 1 ? parseFloat(amounts[1].replace(/[$,]/g, '')) : amount;

      // Extract description and type
      let remainder = rowText;
      dates.forEach(d => { remainder = remainder.replace(d, ''); });
      amounts.forEach(a => { remainder = remainder.replace(a, ''); });
      remainder = remainder.trim();

      // Type patterns to look for
      const typePatterns = ['Direct Debit', 'Direct Credit', 'Debit', 'Credit', 'ATM Withdrawal', 'Purchase'];
      let type = '';
      let description = remainder;

      for (const typeCandidate of typePatterns) {
        const lastIdx = remainder.lastIndexOf(typeCandidate);
        if (lastIdx !== -1) {
          type = typeCandidate;
          description = remainder.substring(0, lastIdx).trim();
          break;
        }
      }

      transactions.push({
        date: transactionDate,
        settlementDate,
        description: description || remainder,
        type,
        amount,
        netAmount,
        reference: `${transactionDate}-${amount.toFixed(2)}-${description.substring(0, 20)}`,
      });
    }

    return transactions;
  } catch (error) {
    console.error('[finance] Error parsing Chime PDF:', error);
    return [];
  }
};

/**
 * Generic CSV parser - will be used for other institution types
 */
const parseGenericCSV = (csvContent) => {
  // For now, just use the Amex parser as a fallback
  return parseAmexCSV(csvContent);
};

/**
 * Parse file content based on parser format
 * Handles both CSV and PDF formats
 */
const parseFile = async (content, parserFormat) => {
  switch (parserFormat) {
    case 'amex_csv':
      return parseAmexCSV(content);
    case 'chase_csv':
      return parseChaseCSV(content);
    case 'chase_checking_csv':
      return parseChaseCheckingCSV(content);
    case 'chime_pdf':
      return await parseChimePDF(content);
    case 'chime_csv':
    case 'generic_csv':
    default:
      return parseGenericCSV(content);
  }
};

/**
 * Generate unique external ID for a transaction
 * Format: finance:{sourceId}:{date}:{amount}:{reference}
 */
const generateExternalId = (sourceId, transaction) => {
  const parts = [
    'finance',
    sourceId,
    transaction.date,
    transaction.amount.toFixed(2),
    transaction.reference || 'no-ref',
  ];
  return parts.join(':');
};

/**
 * Parse date from MM/DD/YYYY format
 */
const parseDate = (dateStr) => {
  if (!dateStr) return null;
  
  // Handle MM/DD/YYYY format
  const slashMatch = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    const [, month, day, year] = slashMatch;
    return new Date(Date.UTC(parseInt(year), parseInt(month) - 1, parseInt(day), 12, 0, 0));
  }
  
  // Handle YYYY-MM-DD or MM/DD/YY format
  const parts = dateStr.split(/[-\/]/);
  if (parts.length === 3) {
    let year, month, day;
    if (parts[0].length === 4) {
      // YYYY-MM-DD
      [year, month, day] = parts.map(Number);
    } else {
      // MM/DD/YY or MM/DD/YYYY
      [month, day, year] = parts.map(Number);
      if (year < 100) year += 2000; // Convert 2-digit year
    }
    
    if (month && day && year) {
      return new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    }
  }
  
  return null;
};


export { parseFile, parseDate, generateExternalId };
