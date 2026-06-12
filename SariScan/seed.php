<?php
/**
 * seed.php - Database seeder script for SariScan.
 * Populates SQLite with sample sari-sari store products for testing lookups.
 */

require_once __DIR__ . '/db.php';

$samples = [
    ['4800016644807', 'Lucky Me Pancit Canton Extra Hot 80g', 18.00],
    ['4800010075300', 'Coca-Cola Original Taste 500mL', 25.00],
    ['4800011111111', 'Nescafé 3-in-1 Original Coffee Mix', 10.00],
    ['4800012345678', 'Lucky Me Pancit Canton Original 80g', 18.00],
    ['4800098765432', 'Chippy Barbecue Flavor 110g', 15.00],
    ['4800166014406', 'Kopiko Black 3-in-1 Coffee 30g', 9.50],
    ['4800016110371', 'SkyFlakes Crackers (10 Packs)', 50.00],
    ['4800888137330', 'Oishi Pillows Chocolate 150g', 24.50]
];

echo "Seeding database with sample products...\n";

try {
    $stmt = $pdo->prepare("INSERT IGNORE INTO products (Barcode, ProductName, Price) VALUES (?, ?, ?)");
    
    $inserted = 0;
    foreach ($samples as $item) {
        $stmt->execute($item);
        if ($stmt->rowCount() > 0) {
            $inserted++;
            echo "Added: {$item[1]} - Php {$item[2]} (Barcode: {$item[0]})\n";
        }
    }
    
    echo "\nSeeding finished. Added $inserted new items.\n";
} catch (PDOException $e) {
    echo "Seeding failed: " . $e->getMessage() . "\n";
}
