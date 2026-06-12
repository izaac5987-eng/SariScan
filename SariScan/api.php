<?php
/**
 * api.php - Backend API for SariScan.
 * Handles product lookups, saves (insert/update), deletion, and listing.
 */

// Enable error reporting for debugging, but catch all exceptions for clean JSON outputs
ini_set('display_errors', 0);
error_reporting(E_ALL);

header('Content-Type: application/json');

require_once __DIR__ . '/db.php';

// Retrieve request action
$action = isset($_GET['action']) ? $_GET['action'] : '';

try {
    switch ($action) {
        case 'lookup':
            $barcode = isset($_GET['barcode']) ? trim($_GET['barcode']) : '';
            if (empty($barcode)) {
                http_response_code(400);
                echo json_encode(['success' => false, 'message' => 'Barcode parameter is required.']);
                exit;
            }

            $stmt = $pdo->prepare("SELECT ProductID, Barcode, ProductName, Price, ProductImage FROM products WHERE Barcode = :barcode LIMIT 1");
            $stmt->execute([':barcode' => $barcode]);
            $product = $stmt->fetch();

            if ($product) {
                // Return found product
                echo json_encode([
                    'success' => true,
                    'found' => true,
                    'product' => [
                        'id' => (int)$product['ProductID'],
                        'barcode' => $product['Barcode'],
                        'name' => $product['ProductName'],
                        'price' => (float)$product['Price'],
                        'image' => $product['ProductImage'] // base64 data URI or null
                    ]
                ]);
            } else {
                // Return not found but successful query
                echo json_encode([
                    'success' => true,
                    'found' => false,
                    'message' => 'Product not found in database.'
                ]);
            }
            break;

        case 'save':
            // Read input parameters (handles both standard POST forms and JSON payloads)
            $input = json_decode(file_get_contents('php://input'), true);
            if (!$input) {
                $input = $_POST;
            }

            $barcode = isset($input['barcode']) ? trim($input['barcode']) : '';
            $name = isset($input['name']) ? trim($input['name']) : '';
            $price = isset($input['price']) ? $input['price'] : '';
            // Accept optional base64 image data URI captured from the camera frame
            $image = isset($input['image']) && !empty($input['image']) ? $input['image'] : null;

            // Validation
            if (empty($barcode)) {
                http_response_code(400);
                echo json_encode(['success' => false, 'message' => 'Barcode is required.']);
                exit;
            }
            if (empty($name)) {
                http_response_code(400);
                echo json_encode(['success' => false, 'message' => 'Product name is required.']);
                exit;
            }
            if ($price === '' || !is_numeric($price) || (float)$price < 0) {
                http_response_code(400);
                echo json_encode(['success' => false, 'message' => 'Price must be a positive number.']);
                exit;
            }

            $price = (float)$price;

            // Check if product with this barcode already exists
            $stmt = $pdo->prepare("SELECT ProductID, ProductImage FROM products WHERE Barcode = :barcode LIMIT 1");
            $stmt->execute([':barcode' => $barcode]);
            $existing = $stmt->fetch();

            if ($existing) {
                // Preserve existing image if no new one provided
                $imageToSave = $image ?? $existing['ProductImage'];
                // Update existing product
                $updateStmt = $pdo->prepare("
                    UPDATE products 
                    SET ProductName = :name, Price = :price, ProductImage = :image
                    WHERE Barcode = :barcode
                ");
                $updateStmt->execute([
                    ':name'    => $name,
                    ':price'   => $price,
                    ':image'   => $imageToSave,
                    ':barcode' => $barcode
                ]);
                $productId = (int)$existing['ProductID'];
                $savedImage = $imageToSave;
                $message = 'Product updated successfully.';
            } else {
                // Insert new product
                $insertStmt = $pdo->prepare("
                    INSERT INTO products (Barcode, ProductName, Price, ProductImage)
                    VALUES (:barcode, :name, :price, :image)
                ");
                $insertStmt->execute([
                    ':barcode' => $barcode,
                    ':name'    => $name,
                    ':price'   => $price,
                    ':image'   => $image
                ]);
                $productId = (int)$pdo->lastInsertId();
                $savedImage = $image;
                $message = 'Product registered successfully.';
            }

            echo json_encode([
                'success' => true,
                'message' => $message,
                'product' => [
                    'id'      => $productId,
                    'barcode' => $barcode,
                    'name'    => $name,
                    'price'   => $price,
                    'image'   => $savedImage
                ]
            ]);
            break;

        case 'delete':
            $input = json_decode(file_get_contents('php://input'), true);
            if (!$input) {
                $input = $_POST;
            }

            $productId = isset($input['product_id']) ? (int)$input['product_id'] : 0;

            if ($productId <= 0) {
                http_response_code(400);
                echo json_encode(['success' => false, 'message' => 'Valid product ID is required.']);
                exit;
            }

            // Verify product exists
            $stmt = $pdo->prepare("SELECT ProductID FROM products WHERE ProductID = :id LIMIT 1");
            $stmt->execute([':id' => $productId]);
            if (!$stmt->fetch()) {
                http_response_code(404);
                echo json_encode(['success' => false, 'message' => 'Product not found.']);
                exit;
            }

            // Perform deletion
            $deleteStmt = $pdo->prepare("DELETE FROM products WHERE ProductID = :id");
            $deleteStmt->execute([':id' => $productId]);

            echo json_encode([
                'success' => true,
                'message' => 'Product deleted successfully.'
            ]);
            break;

        case 'list':
            $search = isset($_GET['search']) ? trim($_GET['search']) : '';
            $page = isset($_GET['page']) ? (int)$_GET['page'] : 1;
            $limit = isset($_GET['limit']) ? (int)$_GET['limit'] : 10;

            if ($page < 1) $page = 1;
            if ($limit < 1 || $limit > 100) $limit = 10;

            $offset = ($page - 1) * $limit;

            // Build query
            $whereClause = "";
            $params = [];
            if (!empty($search)) {
                $whereClause = "WHERE ProductName LIKE :search OR Barcode LIKE :search2";
                $params[':search'] = '%' . $search . '%';
                $params[':search2'] = '%' . $search . '%';
            }

            // Get total count
            $countStmt = $pdo->prepare("SELECT COUNT(*) as total FROM products $whereClause");
            $countStmt->execute($params);
            $totalResult = $countStmt->fetch();
            $total = (int)$totalResult['total'];

            // Fetch products (exclude large image blob from list for performance; use has_image flag instead)
            $selectSql = "SELECT ProductID, Barcode, ProductName, Price, (ProductImage IS NOT NULL AND ProductImage != '') AS has_image FROM products $whereClause ORDER BY ProductID DESC LIMIT :limit OFFSET :offset";
            $selectStmt = $pdo->prepare($selectSql);
            
            $selectStmt->bindValue(':limit', $limit, PDO::PARAM_INT);
            $selectStmt->bindValue(':offset', $offset, PDO::PARAM_INT);
            foreach ($params as $key => $val) {
                $selectStmt->bindValue($key, $val, PDO::PARAM_STR);
            }
            
            $selectStmt->execute();
            $productsRaw = $selectStmt->fetchAll();

            $products = [];
            foreach ($productsRaw as $prod) {
                $products[] = [
                    'id'        => (int)$prod['ProductID'],
                    'barcode'   => $prod['Barcode'],
                    'name'      => $prod['ProductName'],
                    'price'     => (float)$prod['Price'],
                    'has_image' => (bool)$prod['has_image']
                ];
            }

            echo json_encode([
                'success' => true,
                'products' => $products,
                'total' => $total,
                'page' => $page,
                'limit' => $limit,
                'total_pages' => ceil($total / $limit)
            ]);
            break;

        default:
            http_response_code(400);
            echo json_encode(['success' => false, 'message' => 'Invalid action or action not specified.']);
            break;
    }
} catch (Exception $e) {
    http_response_code(500);
    echo json_encode([
        'success' => false,
        'message' => 'An error occurred on the server: ' . $e->getMessage()
    ]);
}
