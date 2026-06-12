<?php
/**
 * db.php - Database connection and automatic schema initialization.
 * Configured for MySQL (standard XAMPP credentials).
 */

$host = 'localhost';
$db   = 'sariscan';
$user = 'root';     // Default XAMPP username
$pass = '';         // Default XAMPP password is empty
$charset = 'utf8mb4';

// Connection options
$options = [
    PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    PDO::ATTR_EMULATE_PREPARES   => false,
];

try {
    // 1. Connect to MySQL server first (without database name to ensure it exists)
    $dsnWithoutDb = "mysql:host=$host;charset=$charset";
    $pdo = new PDO($dsnWithoutDb, $user, $pass, $options);
    
    // 2. Automatically create the database if it does not exist
    $pdo->exec("CREATE DATABASE IF NOT EXISTS `$db` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;");
    
    // 3. Select and switch to the newly created database
    $pdo->exec("USE `$db`;");

    // 4. Create products table if it doesn't exist
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS products (
            ProductID INT AUTO_INCREMENT PRIMARY KEY,
            Barcode VARCHAR(100) UNIQUE NOT NULL,
            ProductName VARCHAR(255) NOT NULL,
            Price DECIMAL(10, 2) NOT NULL,
            ProductImage LONGTEXT DEFAULT NULL,
            INDEX idx_products_barcode (Barcode)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    ");

    // Auto-migration: Check if ProductImage column exists (for users who already created the table)
    $checkColumn = $pdo->query("SHOW COLUMNS FROM `products` LIKE 'ProductImage'");
    if (!$checkColumn->fetch()) {
        $pdo->exec("ALTER TABLE `products` ADD COLUMN `ProductImage` LONGTEXT DEFAULT NULL;");
    }

} catch (PDOException $e) {
    // In case of a database connection error, return a clean JSON error response
    header('Content-Type: application/json');
    http_response_code(500);
    echo json_encode([
        'error' => 'MySQL connection/initialization failed: ' . $e->getMessage()
    ]);
    exit;
}
